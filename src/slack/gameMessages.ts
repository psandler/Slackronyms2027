import type { BallotEntry, EventOf, GameEvent } from '../game/events.js';
import type { Game } from '../game/game.js';
import { findPersona, personaDisplayName } from '../game/personas.js';
import type { Cancel, Scheduler } from '../game/scheduler.js';
import {
  answerModal,
  ballotMessage,
  boardMessage,
  cancelledMessage,
  gameHeaderMessage,
  gameOverMessage,
  HURRY_SECONDS,
  lobbyMessage,
  resultsMessage,
  roundMessage,
  skippedMessage,
  voteCommentText,
  type ModalView,
  type Rendered,
} from './blocks.js';
import { SerialQueue, type Logger, type SlackApi } from './slackApi.js';

export interface GameMessagesDeps {
  api: SlackApi;
  scheduler: Scheduler;
  logger: Logger;
  hostName: string;
}

/** How often the countdown on the board is refreshed. */
const TICK_MS = 10_000;
/** An extra refresh this long before a phase ends. */
const FINAL_TICK_MS = 5_000;
/** After people chat, the board is reposted once the channel has been quiet this long... */
const REPOST_QUIET_MS = 3_000;
/** ...at most this often... */
const REPOST_GAP_MS = 10_000;
/** ...and not when the phase ends this soon (the next phase reposts it instead). */
const REPOST_CUTOFF_MS = 5_000;

/**
 * One Slack message that is posted once and then updated in place.
 * Updates are coalesced: if several are requested before the queue gets to them,
 * Slack sees one update with the latest state.
 */
class MessageSlot {
  private ts_: string | undefined;
  private refreshQueued = false;

  constructor(
    private readonly api: SlackApi,
    private readonly channel: string,
    private readonly queue: SerialQueue,
    private readonly render: () => Rendered,
  ) {}

  post(): void {
    this.queue.enqueue(() => this.doPost());
  }

  /** Posts and lets the caller see whether it worked. */
  postNow(): Promise<void> {
    return this.queue.run(() => this.doPost());
  }

  /** The message's timestamp once posted, for replies in its thread. */
  get ts(): string | undefined {
    return this.ts_;
  }

  refresh(): void {
    if (this.refreshQueued) return;
    this.refreshQueued = true;
    this.queue.enqueue(async () => {
      this.refreshQueued = false;
      await this.deleteStale();
      if (!this.ts_) return; // the post failed; nothing to update
      await this.api.chat.update({ channel: this.channel, ts: this.ts_, ...this.render() });
    });
  }

  /** A repost is waiting in the queue; another request before it runs is the same move. */
  private repostQueued = false;
  /** Old copies Slack wouldn't delete yet. Retried before each update, so none is left with live buttons. */
  private readonly stale: string[] = [];

  /**
   * Moves the message to the bottom of the channel: posts it anew, keeps the new timestamp,
   * then deletes the old one. It runs on the queue, so an update queued after it targets the
   * new message, and one queued before it ran on the old message before it was deleted.
   */
  repost(onFailed: () => void): void {
    if (this.repostQueued) return;
    this.repostQueued = true;
    this.queue.enqueue(async () => {
      this.repostQueued = false;
      await this.deleteStale();
      const old = this.ts_;
      if (!old) return;
      let ts: string | undefined;
      try {
        ts = (await this.api.chat.postMessage({ channel: this.channel, ...this.render() })).ts;
      } catch (error) {
        onFailed();
        throw error; // logged by the queue
      }
      if (!ts) {
        onFailed();
        return;
      }
      this.ts_ = ts;
      this.stale.push(old);
      await this.deleteStale(true);
    });
  }

  /** Deletes old copies. Gone already counts as deleted; others stay for the next try. */
  private async deleteStale(throwOnFailure = false): Promise<void> {
    for (const ts of [...this.stale]) {
      try {
        await this.api.chat.delete({ channel: this.channel, ts });
      } catch (error) {
        if (slackError(error) !== 'message_not_found') {
          if (throwOnFailure) throw error; // logged by the queue; retried before the next update
          continue;
        }
      }
      this.stale.splice(this.stale.indexOf(ts), 1);
    }
  }

  private async doPost(): Promise<void> {
    const result = await this.api.chat.postMessage({ channel: this.channel, ...this.render() });
    this.ts_ = result.ts;
  }
}

interface RoundState {
  round: number;
  totalRounds: number;
  letters: string[];
  endsAt: number;
  answeredIds: string[];
  closed: boolean;
}

interface VoteState {
  round: number;
  letters: string[];
  ballot: BallotEntry[];
  endsAt: number;
  votedIds: string[];
  closed: boolean;
}

/** What the board shows now. */
type Stage =
  | { kind: 'lobby' | 'lobbyCancelled' | 'answering' | 'voting' }
  | { kind: 'results'; event: EventOf<'roundResults'> }
  | { kind: 'skipped'; round: number; letters: string[] }
  | { kind: 'over'; event: EventOf<'gameOver'> }
  | { kind: 'stopped' };

/**
 * Shows one game in its Slack channel with two messages:
 * - the game message, posted first and never moved. Its thread holds the record: round
 *   results, bot comments and the final scores.
 * - the board, updated in place from the lobby to the final scores. When people chat in the
 *   channel during a round or a vote, it's reposted at the bottom so it doesn't scroll away.
 * All Slack calls go through a serial queue, so they happen in the order things happened.
 */
export class GameMessages {
  /** The live messages: the game message and the board, plus the answer forms. */
  private readonly queue: SerialQueue;
  /** The record in the game message's thread, on its own queue so slow posts never hold up the board. */
  private readonly threadQueue: SerialQueue;
  private readonly unsubscribe: () => void;
  private readonly header: MessageSlot;
  private headerState: 'on' | 'over' | 'cancelled' = 'on';
  private readonly board: MessageSlot;
  private disposed = false;
  /** People have chatted below the board since it was last posted. */
  private buried = false;
  private repostTimer: Cancel | null = null;
  private lastRepostAt = Number.NEGATIVE_INFINITY;
  private stage: Stage = { kind: 'lobby' };
  private roundState: RoundState | null = null;
  private voteState: VoteState | null = null;
  private lastRound: EventOf<'roundResults'> | null = null;
  private ticks: Cancel[] = [];
  /** Answer forms that are open now: view id -> player id. Their countdown is kept up to date. */
  private readonly answerForms = new Map<string, string>();

  constructor(
    private readonly game: Game,
    private readonly deps: GameMessagesDeps,
  ) {
    this.queue = new SerialQueue((error) => deps.logger.error('Slack call failed', error));
    this.threadQueue = new SerialQueue((error) => deps.logger.error('Slack call failed', error));
    this.header = this.slot(() =>
      gameHeaderMessage(deps.hostName, this.headerState, this.lastRound ? { round: this.lastRound, nameOf: (id) => this.nameOf(id) } : undefined),
    );
    this.board = this.slot(() => this.renderBoard());
    this.unsubscribe = game.subscribe((event) => this.onEvent(event));
  }

  /**
   * Posts the game message, then the board showing the lobby. Rejects if Slack refuses,
   * for example because the app can't post in the channel.
   */
  async open(): Promise<void> {
    await this.header.postNow();
    await this.board.postNow();
  }

  /** Stops listening to the game and cancels timers. Queued Slack calls still run. */
  dispose(): void {
    this.disposed = true;
    this.clearTicks();
    this.cancelRepost();
    this.unsubscribe();
  }

  /** The board's current timestamp: it changes each time the board is reposted. */
  get boardTs(): string | undefined {
    return this.board.ts;
  }

  /**
   * Someone posted in the channel (not in a thread), so the board is no longer at the bottom.
   * During a round or a vote it's reposted after a quiet spell; otherwise, when the next one starts.
   */
  noteChatter(): void {
    if (this.disposed) return;
    this.buried = true;
    if (this.activeEndsAt() === null) return;
    this.cancelRepost();
    this.repostTimer = this.deps.scheduler.schedule(REPOST_QUIET_MS, () => this.tryRepost());
  }

  /** Resolves once every queued Slack call has finished. */
  async idle(): Promise<void> {
    await Promise.all([this.queue.idle(), this.threadQueue.idle()]);
  }

  /** The answer form for this player, with the countdown as it is now. */
  answerForm(playerId: string, closed = false): ModalView {
    return answerModal({
      gameId: this.game.id,
      round: this.game.roundNumber,
      letters: this.game.currentLetters(),
      currentAnswer: this.game.currentAnswer(playerId),
      maxLength: this.game.settings.maxAnswerLength,
      secondsLeft: this.roundState ? this.secondsUntil(this.roundState.endsAt) : 0,
      closed,
    });
  }

  /** Keeps an open answer form's countdown up to date until it's closed or answering ends. */
  trackAnswerForm(viewId: string, playerId: string): void {
    if (this.roundState && !this.roundState.closed) this.answerForms.set(viewId, playerId);
  }

  forgetAnswerForm(viewId: string): void {
    this.answerForms.delete(viewId);
  }

  private onEvent(event: GameEvent): void {
    switch (event.type) {
      case 'lobbyUpdated':
        this.board.refresh();
        break;

      case 'gameStarted':
        break; // the first round follows at once

      case 'roundStarted': {
        this.roundState = {
          round: event.round,
          totalRounds: event.totalRounds,
          letters: event.letters,
          endsAt: event.endsAt,
          answeredIds: [],
          closed: false,
        };
        this.voteState = null;
        this.answerForms.clear();
        this.show({ kind: 'answering' });
        this.scheduleTicks(event.endsAt, () => {
          this.board.refresh();
          this.updateAnswerForms(false);
        });
        break;
      }

      case 'answerAccepted':
        if (this.roundState) {
          this.roundState.answeredIds = event.answeredIds;
          this.board.refresh();
        }
        break;

      case 'roundSkipped':
        this.closeRound();
        this.show({ kind: 'skipped', round: event.round, letters: event.letters });
        this.postInThread(skippedMessage(event.round, event.letters));
        break;

      case 'votingStarted':
        this.closeRound();
        this.voteState = {
          round: event.round,
          letters: event.letters,
          ballot: event.ballot,
          endsAt: event.endsAt,
          votedIds: [],
          closed: false,
        };
        this.show({ kind: 'voting' });
        this.scheduleTicks(event.endsAt, () => this.board.refresh());
        break;

      case 'voteAccepted':
        if (this.voteState) {
          this.voteState.votedIds = event.votedIds;
          this.board.refresh();
        }
        break;

      case 'roundResults':
        this.closeVote();
        this.lastRound = event;
        this.header.refresh(); // the game message shows the latest round too
        this.show({ kind: 'results', event });
        this.postResults(event);
        break;

      case 'gameOver':
        this.closeRound();
        this.closeVote();
        this.show({ kind: 'over', event });
        this.headerState = 'over';
        this.header.refresh();
        // In the thread only: the board, the latest message in the channel, already shows the winner.
        this.postInThread(gameOverMessage(event.standings, event.winnerIds));
        this.dispose();
        break;

      case 'gameCancelled':
        this.closeRound();
        this.closeVote();
        this.show({ kind: this.stage.kind === 'lobby' ? 'lobbyCancelled' : 'stopped' });
        this.headerState = 'cancelled';
        this.header.refresh();
        this.dispose();
        break;
    }
  }

  private show(stage: Stage): void {
    this.stage = stage;
    if (this.buried && this.activeEndsAt() !== null) {
      // People chatted during the pause (or the last seconds): start the new phase at the bottom,
      // keeping to the gap between reposts. Until then, the board is updated where it is.
      this.cancelRepost();
      const wait = this.lastRepostAt + REPOST_GAP_MS - this.deps.scheduler.now();
      if (wait <= 0) {
        this.repostBoard();
        return;
      }
      this.board.refresh();
      this.repostTimer = this.deps.scheduler.schedule(wait, () => this.tryRepost());
    } else {
      this.board.refresh();
    }
  }

  /** When the current round or vote ends, or null if neither is open. */
  private activeEndsAt(): number | null {
    if (this.stage.kind === 'answering' && this.roundState && !this.roundState.closed) return this.roundState.endsAt;
    if (this.stage.kind === 'voting' && this.voteState && !this.voteState.closed) return this.voteState.endsAt;
    return null;
  }

  private tryRepost(): void {
    this.repostTimer = null;
    const endsAt = this.activeEndsAt();
    if (!this.buried || endsAt === null) return;
    const now = this.deps.scheduler.now();
    if (endsAt - now <= REPOST_CUTOFF_MS) return; // too late in the phase; the next phase reposts
    const wait = this.lastRepostAt + REPOST_GAP_MS - now;
    if (wait > 0) {
      this.repostTimer = this.deps.scheduler.schedule(wait, () => this.tryRepost());
      return;
    }
    this.repostBoard();
  }

  private repostBoard(): void {
    this.buried = false;
    this.lastRepostAt = this.deps.scheduler.now();
    this.board.repost(() => {
      // Slack refused the new board, so the old one is still buried: try again after the usual gap.
      this.buried = true;
      if (this.disposed || this.repostTimer) return; // newer chatter already has one scheduled
      this.repostTimer = this.deps.scheduler.schedule(REPOST_GAP_MS, () => this.tryRepost());
    });
  }

  private cancelRepost(): void {
    this.repostTimer?.();
    this.repostTimer = null;
  }

  private renderBoard(): Rendered {
    const stage = this.stage;
    const nameOf = (id: string) => this.nameOf(id);
    const board = (main: Rendered, extras: { lastRound?: boolean; scores?: boolean } = {}) =>
      boardMessage({
        hostName: this.deps.hostName,
        main,
        lastRound: extras.lastRound && this.lastRound ? this.lastRound : undefined,
        standings: extras.scores ? this.game.standings() : undefined,
        nameOf,
      });

    switch (stage.kind) {
      case 'lobby':
      case 'lobbyCancelled':
        return board(
          lobbyMessage({
            gameId: this.game.id,
            hostName: this.deps.hostName,
            players: this.game.getPlayers(),
            minPlayers: this.game.settings.minPlayers,
            maxPlayers: this.game.settings.maxPlayers,
            state: stage.kind === 'lobby' ? 'open' : 'cancelled',
            availableBots: this.game.availablePersonas().map((p) => ({ id: p.id, label: `${personaDisplayName(p)}: ${p.label}` })),
          }),
        );
      case 'answering': {
        const state = this.roundState!;
        return board(
          roundMessage({
            gameId: this.game.id,
            round: state.round,
            totalRounds: state.totalRounds,
            letters: state.letters,
            secondsLeft: this.secondsUntil(state.endsAt),
            answeredNames: state.answeredIds.map(nameOf),
            closed: state.closed,
          }),
          { lastRound: true, scores: true },
        );
      }
      case 'voting': {
        const state = this.voteState!;
        return board(
          ballotMessage({
            gameId: this.game.id,
            round: state.round,
            letters: state.letters,
            ballot: state.ballot,
            secondsLeft: this.secondsUntil(state.endsAt),
            votedNames: state.votedIds.map(nameOf),
            closed: state.closed,
          }),
          { scores: true },
        );
      }
      case 'results':
        return board(this.resultsOf(stage.event));
      case 'skipped':
        return board(skippedMessage(stage.round, stage.letters), { lastRound: true, scores: true });
      case 'over':
        return board(gameOverMessage(stage.event.standings, stage.event.winnerIds));
      case 'stopped':
        return board(cancelledMessage(this.deps.hostName), { scores: true });
    }
  }

  private resultsOf(event: EventOf<'roundResults'>): Rendered {
    return resultsMessage(event.round, event.totalRounds, event.letters, event.score, event.standings, (id) => this.nameOf(id), event.comments.length);
  }

  private closeRound(): void {
    const state = this.roundState;
    if (!state || state.closed) return;
    state.closed = true;
    this.clearTicks();
    this.board.refresh();
    this.updateAnswerForms(true);
    this.answerForms.clear();
  }

  /** Updates every open answer form. A form the player has already closed is dropped. */
  private updateAnswerForms(closed: boolean): void {
    for (const [viewId, playerId] of this.answerForms) {
      const view = this.answerForm(playerId, closed);
      this.queue.enqueue(async () => {
        try {
          await this.deps.api.views.update({ view_id: viewId, view });
        } catch (error) {
          // Slack says not_found once the form is closed or submitted; anything else may pass, so keep it.
          if (slackError(error) === 'not_found') this.answerForms.delete(viewId);
          else this.deps.logger.error('Could not update an answer form', error);
        }
      });
    }
  }

  private closeVote(): void {
    const state = this.voteState;
    if (!state || state.closed) return;
    state.closed = true;
    this.clearTicks();
    this.board.refresh();
  }

  private slot(render: () => Rendered): MessageSlot {
    return new MessageSlot(this.deps.api, this.game.channelId, this.queue, render);
  }

  /** Posts a reply in the game message's thread. */
  private postInThread(message: Rendered): void {
    this.threadQueue.enqueue(async () => {
      const threadTs = this.header.ts;
      if (!threadTs) return;
      await this.deps.api.chat.postMessage({
        channel: this.game.channelId,
        thread_ts: threadTs,
        ...message,
      });
    });
  }

  /** Posts the results in the game message's thread, then each vote comment from the bot that wrote it. */
  private postResults(event: EventOf<'roundResults'>): void {
    const message = this.resultsOf(event);
    const answerText = new Map(event.score.answers.map((a) => [a.authorId, a.text]));
    this.threadQueue.enqueue(async () => {
      const ts = this.header.ts;
      if (!ts) return;
      await this.deps.api.chat.postMessage({ channel: this.game.channelId, thread_ts: ts, ...message });
      for (const comment of event.comments) {
        try {
          await this.postComment(ts, comment.voterId, answerText.get(comment.authorId) ?? '', comment.text);
        } catch (error) {
          this.deps.logger.error('Could not post a vote comment', error);
        }
      }
    });
  }

  /** Slack refuses a custom name and icon without the chat:write.customize scope; after the first refusal, post plainly. */
  private canCustomize = true;

  private async postComment(threadTs: string, voterId: string, answerText: string, comment: string): Promise<void> {
    const player = this.game.getPlayer(voterId);
    const persona = player?.personaId ? findPersona(player.personaId) : undefined;
    const name = player?.name ?? voterId;
    const base = { channel: this.game.channelId, thread_ts: threadTs };
    if (this.canCustomize) {
      try {
        await this.deps.api.chat.postMessage({
          ...base,
          text: voteCommentText(answerText, comment, null),
          username: persona?.name ?? name,
          icon_emoji: persona?.iconEmoji ?? ':robot_face:',
        });
        return;
      } catch (error) {
        if (!isScopeError(error)) throw error;
        this.canCustomize = false;
      }
    }
    await this.deps.api.chat.postMessage({ ...base, text: voteCommentText(answerText, comment, name) });
  }

  private nameOf(playerId: string): string {
    return this.game.getPlayer(playerId)?.name ?? playerId;
  }

  private secondsUntil(endsAt: number): number {
    return Math.max(0, Math.ceil((endsAt - this.deps.scheduler.now()) / 1000));
  }

  /** Refreshes the countdown every 10 seconds, plus at 10 and 5 seconds before the end. */
  private scheduleTicks(endsAt: number, refresh: () => void): void {
    this.clearTicks();
    const now = this.deps.scheduler.now();
    const times = new Set<number>();
    for (let t = now + TICK_MS; t < endsAt - FINAL_TICK_MS; t += TICK_MS) times.add(t);
    // Also when the countdown turns urgent, so that shows on time.
    if (endsAt - HURRY_SECONDS * 1000 > now) times.add(endsAt - HURRY_SECONDS * 1000);
    if (endsAt - FINAL_TICK_MS > now) times.add(endsAt - FINAL_TICK_MS);
    for (const t of times) this.ticks.push(this.deps.scheduler.schedule(t - now, refresh));
  }

  private clearTicks(): void {
    for (const cancel of this.ticks) cancel();
    this.ticks = [];
  }
}

/** The error code from a failed Slack Web API call, such as "not_found". */
function slackError(error: unknown): string | undefined {
  return (error as { data?: { error?: string } } | undefined)?.data?.error;
}

function isScopeError(error: unknown): boolean {
  const code = slackError(error);
  return code === 'missing_scope' || code === 'not_allowed_token_type';
}
