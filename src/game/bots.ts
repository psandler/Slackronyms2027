import type { BallotEntry, GameEvent } from './events.js';
import type { Game } from './game.js';
import { checkAnswer } from './letters.js';
import { findPersona, type Persona } from './personas.js';
import { pick, randomBetween, type Random } from './random.js';
import type { Cancel, Scheduler } from './scheduler.js';
import { defaultWordBank, type WordBank } from './wordBank.js';

export type MaybePromise<T> = T | Promise<T>;

export interface AnswerRequest {
  botId: string;
  persona: Persona | undefined;
  letters: readonly string[];
  /** Aborted once the answer is no longer wanted (timed out, or the phase ended). A slow brain should stop. */
  signal?: AbortSignal;
}

export interface VoteRequest {
  botId: string;
  persona: Persona | undefined;
  letters: readonly string[];
  /** The ballot without the bot's own answer. */
  ballot: readonly BallotEntry[];
  /** Aborted once the vote is no longer wanted (timed out, or the phase ended). */
  signal?: AbortSignal;
}

export interface VoteDecision {
  ballotId: string;
  /** Why the bot picked it, shown with the results. */
  comment?: string;
}

/** Decides what a bot says. Can answer at once (the word list) or take time (an LLM). */
export interface BotBrain {
  /** An answer, or several in order of preference: if one is taken by another player, the next is tried. */
  answer(request: AnswerRequest): MaybePromise<string | readonly string[]>;
  vote(request: VoteRequest): MaybePromise<VoteDecision>;
}

/** The simple brain: random words for each letter, and a random vote. Never fails. */
export class WordListBrain implements BotBrain {
  constructor(
    private readonly random: Random,
    private readonly words: WordBank = defaultWordBank,
  ) {}

  answer({ letters }: AnswerRequest): string {
    return letters.map((l) => this.words.wordFor(l, this.random)).join(' ');
  }

  vote({ ballot }: VoteRequest): VoteDecision {
    return { ballotId: pick(this.random, ballot).id };
  }
}

export interface BotDeps {
  scheduler: Scheduler;
  random: Random;
  /** Defaults to the word list. */
  brain?: BotBrain;
  /** Used when the brain fails, gives an unusable reply or takes too long. Defaults to the word list. */
  fallback?: BotBrain;
  /** How long a slow brain gets before the fallback steps in. */
  thinkTimeoutMs?: number;
  onBrainError?: (error: unknown) => void;
  words?: WordBank;
}

const DEFAULT_THINK_TIMEOUT_MS = 20_000;

const toList = (answer: string | readonly string[]): string[] => (typeof answer === 'string' ? [answer] : [...answer]);

function isPromise<T>(value: MaybePromise<T>): value is Promise<T> {
  return typeof (value as Promise<T> | undefined)?.then === 'function';
}

/**
 * Plays every bot seated in a game. Each bot starts thinking as soon as a phase begins,
 * and acts at a random moment within the bot delay window in the settings, or as soon
 * after it as its brain is ready. Bots always answer and vote, and never vote for themselves.
 */
export class BotDriver {
  private pending: Cancel[] = [];
  /** Makes each bot that's still waiting for its moment act as soon as it's ready. */
  private hurries: (() => void)[] = [];
  /** The humans the bots are waiting for in this phase; once they've all acted, the bots stop waiting. */
  private waitingFor = new Set<string>();
  private readonly unsubscribe: () => void;
  private readonly brain: BotBrain;
  private readonly fallback: BotBrain;

  constructor(
    private readonly game: Game,
    private readonly deps: BotDeps,
  ) {
    this.fallback = deps.fallback ?? new WordListBrain(deps.random, deps.words);
    this.brain = deps.brain ?? this.fallback;
    this.unsubscribe = game.subscribe((event) => this.onEvent(event));
  }

  private onEvent(event: GameEvent): void {
    switch (event.type) {
      case 'roundStarted':
        this.cancelPending();
        for (const bot of this.bots()) {
          const base = { botId: bot.id, persona: bot.persona, letters: event.letters };
          const fits = (text: string) => checkAnswer(event.letters, text, this.game.settings.maxAnswerLength).ok;
          const fallback = () => toList(this.fallback.answer(base) as string | readonly string[]).filter(fits);
          this.act<string[]>({
            round: event.round,
            phase: 'answering',
            delay: this.game.settings.botAnswerDelayMs,
            think: (signal) => {
              const thought = this.brain.answer({ ...base, signal });
              return isPromise(thought) ? thought.then((a) => toList(a).filter(fits)) : toList(thought).filter(fits);
            },
            fallback,
            usable: (answers) => answers.length > 0,
            apply: (answers) => this.submitFirstFree(bot.id, answers, fallback),
          });
        }
        this.waitFor(this.humanIds());
        break;

      case 'answerAccepted':
        this.done(event.playerId);
        break;

      case 'voteAccepted':
        this.done(event.voterId);
        break;

      case 'votingStarted':
        this.cancelPending();
        for (const bot of this.bots()) {
          const own = this.game.ownBallotId(bot.id);
          const ballot = event.ballot.filter((b) => b.id !== own);
          if (ballot.length === 0) continue;
          const request: VoteRequest = { botId: bot.id, persona: bot.persona, letters: event.letters, ballot };
          this.act({
            round: event.round,
            phase: 'voting',
            delay: this.game.settings.botVoteDelayMs,
            think: (signal) => this.brain.vote({ ...request, signal }),
            fallback: () => this.fallback.vote(request) as VoteDecision,
            usable: (decision) => ballot.some((b) => b.id === decision.ballotId),
            apply: (decision) => this.game.vote(bot.id, decision.ballotId, decision.comment),
          });
        }
        // A human whose own answer is the only one on the ballot can't vote, so don't wait for them.
        this.waitFor(this.humanIds().filter((id) => event.ballot.some((b) => b.id !== this.game.ownBallotId(id))));
        break;

      case 'gameOver':
      case 'gameCancelled':
        this.cancelPending();
        this.unsubscribe();
        break;
    }
  }

  /**
   * Thinks, waits for the bot's moment, then acts, but only if the game is still in the
   * same round and phase. A brain that throws, rejects, replies with something unusable
   * or takes longer than the timeout is replaced by the fallback.
   */
  private act<T>(plan: {
    round: number;
    phase: 'answering' | 'voting';
    delay: readonly [number, number];
    /** The signal is aborted when the thought is no longer wanted. */
    think: (signal: AbortSignal) => MaybePromise<T>;
    fallback: () => T;
    usable: (value: T) => boolean;
    apply: (value: T) => void;
  }): void {
    let decided: { value: T } | null = null;
    let due = false;
    let done = false;
    // Stops a slow brain (an LLM call) once its answer can't be used, so it doesn't hold up the model.
    const abort = new AbortController();
    this.pending.push(() => abort.abort());

    const perform = () => {
      if (done || !decided) return;
      done = true;
      if (this.game.roundNumber === plan.round && this.game.phase === plan.phase) plan.apply(decided.value);
    };
    const decide = (value: T | undefined) => {
      if (decided) return;
      decided = { value: value !== undefined && plan.usable(value) ? value : plan.fallback() };
      if (due) perform();
    };
    const failed = (error: unknown) => {
      if (abort.signal.aborted) return; // we stopped it ourselves
      this.deps.onBrainError?.(error);
      decide(undefined);
    };

    try {
      const thought = plan.think(abort.signal);
      if (isPromise(thought)) {
        thought.then(decide, failed);
        const timeoutMs = this.deps.thinkTimeoutMs ?? DEFAULT_THINK_TIMEOUT_MS;
        this.pending.push(
          this.deps.scheduler.schedule(timeoutMs, () => {
            if (decided) return;
            this.deps.onBrainError?.(new Error(`No reply within ${timeoutMs / 1000}s`));
            abort.abort();
            decide(undefined);
          }),
        );
      } else {
        decide(thought);
      }
    } catch (error) {
      failed(error);
    }

    const now = () => {
      due = true;
      perform();
    };
    const [min, max] = plan.delay;
    this.pending.push(this.deps.scheduler.schedule(randomBetween(this.deps.random, min, max), now));
    this.hurries.push(now);
  }

  /** Starts waiting for these humans. With nobody to wait for, the bots act as soon as they're ready. */
  private waitFor(humanIds: readonly string[]): void {
    this.waitingFor = new Set(humanIds);
    if (this.waitingFor.size === 0) this.hurry();
  }

  private done(playerId: string): void {
    if (!this.waitingFor.delete(playerId) || this.waitingFor.size > 0) return;
    this.hurry();
  }

  /**
   * Every human has acted, so the bots stop waiting for their random moment.
   * It runs on the next tick, not inside the human's own submit or vote.
   */
  private hurry(): void {
    const hurries = this.hurries;
    this.pending.push(this.deps.scheduler.schedule(0, () => hurries.forEach((h) => h())));
  }

  private humanIds(): string[] {
    return this.game
      .getPlayers()
      .filter((p) => !p.isBot)
      .map((p) => p.id);
  }

  /**
   * Submits the bot's first answer that nobody else has taken. If they're all taken,
   * it tries a few more from the fallback, which (like the word list) varies each time.
   */
  private submitFirstFree(botId: string, answers: readonly string[], fallback: () => string[]): void {
    for (const text of answers) if (this.game.submitAnswer(botId, text).ok) return;
    for (let attempt = 0; attempt < 5; attempt++) {
      for (const text of fallback()) if (this.game.submitAnswer(botId, text).ok) return;
    }
  }

  private bots() {
    return this.game
      .getPlayers()
      .filter((p) => p.isBot)
      .map((p) => ({ id: p.id, persona: p.personaId ? findPersona(p.personaId) : undefined }));
  }

  private cancelPending(): void {
    for (const cancel of this.pending) cancel();
    this.pending = [];
    this.hurries = [];
    this.waitingFor.clear();
  }
}
