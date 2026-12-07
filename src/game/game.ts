import { randomUUID } from 'node:crypto';
import { botName } from './botNames.js';
import type { BallotEntry, GameEvent, PlayerView, Standing, VoteComment } from './events.js';
import { checkAnswer, generateLetters } from './letters.js';
import { findPersona, PERSONAS, personaDisplayName, type Persona } from './personas.js';
import { pick, shuffle, type Random } from './random.js';
import type { Cancel, Scheduler } from './scheduler.js';
import { scoreRound } from './scoring.js';
import { answerTimeMs, defaultSettings, type GameSettings } from './settings.js';

export type Phase = 'lobby' | 'answering' | 'voting' | 'intermission' | 'finished' | 'cancelled';

export type Result = { ok: true } | { ok: false; error: string };

export interface Player extends PlayerView {
  score: number;
}

export interface GameDeps {
  scheduler: Scheduler;
  random: Random;
  settings?: GameSettings;
  id?: string;
  /** Called if an event listener throws; defaults to console.error. */
  onListenerError?: (error: unknown, event: GameEvent) => void;
}

interface SubmittedAnswer {
  text: string;
  submittedAt: number;
}

interface BallotLine extends BallotEntry {
  authorId: string;
}

interface RoundState {
  number: number;
  letters: string[];
  answers: Map<string, SubmittedAnswer>;
  ballot: BallotLine[];
  /** voterId -> ballot entry id */
  votes: Map<string, string>;
  /** voterId -> comment left with their current vote */
  comments: Map<string, string>;
}

/**
 * What makes two answers the same: their words, ignoring case, punctuation and spacing.
 * Like checkAnswer, only pieces with a letter count as words, so "Tacos 123 Beans" is "tacos beans".
 */
export function answerKey(text: string): string {
  return text
    .normalize('NFD')
    .toLowerCase()
    .split(/\s+/)
    .filter((piece) => /\p{L}/u.test(piece))
    .map((word) => word.replace(/[^\p{L}\p{N}]/gu, ''))
    .join(' ');
}

const OK: Result = { ok: true };
const fail = (error: string): Result => ({ ok: false, error });

/**
 * One game, from lobby to final scores. Pure game logic: no Slack.
 * Commands return a Result; everything that happens is announced as a GameEvent.
 */
export class Game {
  readonly id: string;
  readonly settings: GameSettings;

  private _phase: Phase = 'lobby';
  private readonly players = new Map<string, Player>();
  private round: RoundState | null = null;
  private botsAdded = 0;
  private cancelTimer: Cancel | null = null;
  private readonly listeners = new Set<(event: GameEvent) => void>();

  constructor(
    readonly channelId: string,
    readonly hostId: string,
    private readonly deps: GameDeps,
  ) {
    this.id = deps.id ?? randomUUID();
    this.settings = deps.settings ?? defaultSettings;
  }

  // ---- Queries ----

  get phase(): Phase {
    return this._phase;
  }

  get isActive(): boolean {
    return this._phase !== 'finished' && this._phase !== 'cancelled';
  }

  get totalRounds(): number {
    return this.settings.letterSequence.length;
  }

  get roundNumber(): number {
    return this.round?.number ?? 0;
  }

  getPlayers(): Player[] {
    return [...this.players.values()].map((p) => ({ ...p }));
  }

  getPlayer(id: string): Player | undefined {
    const p = this.players.get(id);
    return p && { ...p };
  }

  standings(): Standing[] {
    return this.getPlayers().sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  }

  /** The ballot id of this player's own answer in the current vote, if any. */
  ownBallotId(playerId: string): string | undefined {
    return this.round?.ballot.find((line) => line.authorId === playerId)?.id;
  }

  /** The current round's letters, or [] before the first round. */
  currentLetters(): string[] {
    return [...(this.round?.letters ?? [])];
  }

  /** This player's accepted answer in the current answering phase, if any. */
  currentAnswer(playerId: string): string | undefined {
    return this._phase === 'answering' ? this.round?.answers.get(playerId)?.text : undefined;
  }

  subscribe(listener: (event: GameEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // ---- Lobby commands ----

  join(playerId: string, name: string): Result {
    if (this._phase !== 'lobby') return fail('The game has already started.');
    if (this.players.has(playerId)) return fail("You're already in this game.");
    if (this.isFull()) return fail(`The game is full (${this.settings.maxPlayers} players).`);
    this.players.set(playerId, { id: playerId, name, isBot: false, score: 0 });
    this.emitLobby();
    return OK;
  }

  leave(playerId: string): Result {
    if (this._phase !== 'lobby') return fail("You can't leave once the game has started.");
    if (!this.players.delete(playerId)) return fail("You're not in this game.");
    this.emitLobby();
    return OK;
  }

  /** Personas not yet seated, in display order. */
  availablePersonas(): Persona[] {
    const used = new Set([...this.players.values()].map((p) => p.personaId));
    return PERSONAS.filter((p) => !used.has(p.id));
  }

  /**
   * Seats a bot. With a persona id, that persona plays (each persona at most once);
   * without one, a random unseated persona does. Past the last persona, bots get plain names.
   */
  addBot(requesterId: string, personaId?: string): Result {
    if (requesterId !== this.hostId) return fail('Only the host can add bots.');
    if (this._phase !== 'lobby') return fail('Bots can only be added before the game starts.');
    if (this.isFull()) return fail(`The game is full (${this.settings.maxPlayers} players).`);

    let persona: Persona | undefined;
    if (personaId !== undefined) {
      persona = findPersona(personaId);
      if (!persona) return fail("There's no bot by that name.");
      if (!this.availablePersonas().some((p) => p.id === personaId)) return fail(`${persona.name} is already playing.`);
    } else {
      const available = this.availablePersonas();
      persona = available.length ? pick(this.deps.random, available) : undefined;
    }

    const id = `bot-${this.botsAdded + 1}`;
    const name = persona ? personaDisplayName(persona) : botName(this.botsAdded);
    this.players.set(id, { id, name, isBot: true, score: 0, ...(persona ? { personaId: persona.id } : {}) });
    this.botsAdded++;
    this.emitLobby();
    return OK;
  }

  start(requesterId: string): Result {
    if (requesterId !== this.hostId) return fail('Only the host can start the game.');
    if (this._phase !== 'lobby') return fail('The game has already started.');
    const { minPlayers } = this.settings;
    if (this.players.size < minPlayers) {
      return fail(`You need at least ${minPlayers} players to start (there are ${this.players.size}).`);
    }
    this.emit({ type: 'gameStarted', players: this.playerViews(), totalRounds: this.totalRounds });
    this.startRound();
    return OK;
  }

  /** Host-only stop, at any point before the game ends. */
  cancel(requesterId: string): Result {
    if (requesterId !== this.hostId) return fail('Only the host can stop the game.');
    if (!this.isActive) return fail('The game is already over.');
    this.clearTimer();
    this._phase = 'cancelled';
    this.emit({ type: 'gameCancelled', byPlayerId: requesterId });
    return OK;
  }

  // ---- Round commands ----

  submitAnswer(playerId: string, text: string): Result {
    const round = this.round;
    if (this._phase !== 'answering' || !round) return fail('Answers are closed right now.');
    if (!this.players.has(playerId)) return fail("You're not in this game.");

    const check = checkAnswer(round.letters, text, this.settings.maxAnswerLength);
    if (!check.ok) return check;

    const key = answerKey(check.text);
    for (const [otherId, other] of round.answers) {
      if (otherId !== playerId && answerKey(other.text) === key) {
        return fail('Someone already wrote that one! Change at least one word.');
      }
    }

    const replaced = round.answers.has(playerId);
    round.answers.set(playerId, { text: check.text, submittedAt: this.deps.scheduler.now() });
    this.emit({
      type: 'answerAccepted',
      round: round.number,
      playerId,
      replaced,
      answeredIds: [...round.answers.keys()],
    });

    if (round.answers.size === this.players.size) this.endAnswering();
    return OK;
  }

  /** Records a vote. An optional comment (bots explain their pick) is shown with the results. */
  vote(voterId: string, ballotId: string, comment?: string): Result {
    const round = this.round;
    if (this._phase !== 'voting' || !round) return fail('Voting is closed right now.');
    if (!this.players.has(voterId)) return fail("You're not in this game.");
    const line = round.ballot.find((l) => l.id === ballotId);
    if (!line) return fail("That answer isn't on the ballot.");
    if (line.authorId === voterId) return fail("You can't vote for your own answer.");

    const changed = round.votes.has(voterId);
    round.votes.set(voterId, ballotId);
    const trimmed = comment?.trim();
    if (trimmed) round.comments.set(voterId, trimmed);
    else round.comments.delete(voterId);
    this.emit({ type: 'voteAccepted', round: round.number, voterId, changed, votedIds: [...round.votes.keys()] });

    this.closeVotingIfEveryoneVoted();
    return OK;
  }

  // ---- Phase transitions ----

  private startRound(): void {
    const number = (this.round?.number ?? 0) + 1;
    const letterCount = this.settings.letterSequence[number - 1] ?? 3;
    const letters = generateLetters(letterCount, this.settings.letterPool, this.deps.random);
    this.round = { number, letters, answers: new Map(), ballot: [], votes: new Map(), comments: new Map() };
    this._phase = 'answering';

    const duration = answerTimeMs(this.settings, letterCount);
    this.setTimer(duration, () => this.endAnswering());
    this.emit({
      type: 'roundStarted',
      round: number,
      totalRounds: this.totalRounds,
      letters,
      endsAt: this.deps.scheduler.now() + duration,
    });
  }

  private endAnswering(): void {
    const round = this.round;
    if (this._phase !== 'answering' || !round) return;
    this.clearTimer();

    if (round.answers.size === 0) {
      this._phase = 'intermission';
      this.emit({ type: 'roundSkipped', round: round.number, letters: round.letters });
      this.afterRound();
      return;
    }

    round.ballot = shuffle(this.deps.random, [...round.answers]).map(([authorId, a], i) => ({
      id: `r${round.number}-${i + 1}`,
      authorId,
      text: a.text,
    }));
    this._phase = 'voting';
    this.setTimer(this.settings.voteMs, () => this.endVoting());
    this.emit({
      type: 'votingStarted',
      round: round.number,
      letters: round.letters,
      ballot: round.ballot.map(({ id, text }) => ({ id, text })),
      endsAt: this.deps.scheduler.now() + this.settings.voteMs,
    });
    this.closeVotingIfEveryoneVoted();
  }

  private closeVotingIfEveryoneVoted(): void {
    const round = this.round;
    if (this._phase !== 'voting' || !round) return;
    const eligible = [...this.players.keys()].filter((id) => round.ballot.some((l) => l.authorId !== id));
    if (eligible.every((id) => round.votes.has(id))) this.endVoting();
  }

  private endVoting(): void {
    const round = this.round;
    if (this._phase !== 'voting' || !round) return;
    this.clearTimer();

    const authorOf = new Map(round.ballot.map((l) => [l.id, l.authorId]));
    const votes = new Map<string, string>();
    for (const [voterId, ballotId] of round.votes) {
      const authorId = authorOf.get(ballotId);
      if (authorId) votes.set(voterId, authorId);
    }

    const score = scoreRound({
      letterCount: round.letters.length,
      answers: [...round.answers].map(([authorId, a]) => ({ authorId, ...a })),
      votes,
      speedBonus: this.settings.speedBonus,
      votedForWinnerBonus: this.settings.votedForWinnerBonus,
    });
    for (const [playerId, points] of score.pointsByPlayer) {
      const player = this.players.get(playerId);
      if (player) player.score += points;
    }

    const comments: VoteComment[] = [];
    for (const [voterId, text] of round.comments) {
      const authorId = votes.get(voterId);
      if (authorId) comments.push({ voterId, authorId, text });
    }

    this._phase = 'intermission';
    this.emit({
      type: 'roundResults',
      round: round.number,
      totalRounds: this.totalRounds,
      letters: round.letters,
      score,
      standings: this.standings(),
      comments,
    });
    this.afterRound();
  }

  private afterRound(): void {
    if (this.roundNumber >= this.totalRounds) {
      this.finish();
      return;
    }
    this.setTimer(this.settings.interRoundPauseMs, () => {
      if (this._phase === 'intermission') this.startRound();
    });
  }

  private finish(): void {
    this.clearTimer();
    this._phase = 'finished';
    const standings = this.standings();
    const top = standings[0]?.score ?? 0;
    this.emit({ type: 'gameOver', standings, winnerIds: standings.filter((s) => s.score === top).map((s) => s.id) });
  }

  // ---- Helpers ----

  private isFull(): boolean {
    return this.players.size >= this.settings.maxPlayers;
  }

  private playerViews(): PlayerView[] {
    return [...this.players.values()].map(({ id, name, isBot, personaId }) => ({
      id,
      name,
      isBot,
      ...(personaId ? { personaId } : {}),
    }));
  }

  private emitLobby(): void {
    this.emit({ type: 'lobbyUpdated', players: this.playerViews() });
  }

  private setTimer(delayMs: number, task: () => void): void {
    this.clearTimer();
    this.cancelTimer = this.deps.scheduler.schedule(delayMs, task);
  }

  private clearTimer(): void {
    this.cancelTimer?.();
    this.cancelTimer = null;
  }

  private emit(event: GameEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        (this.deps.onListenerError ?? ((e) => console.error('Game event listener failed', e)))(error, event);
      }
    }
  }
}
