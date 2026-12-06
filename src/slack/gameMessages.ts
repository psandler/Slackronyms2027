import type { BallotEntry, EventOf, GameEvent } from '../game/events.js';
import type { Game } from '../game/game.js';
import { findPersona, personaDisplayName } from '../game/personas.js';
import type { Cancel, Scheduler } from '../game/scheduler.js';
import {
  ballotMessage,
  cancelledMessage,
  gameOverMessage,
  lobbyMessage,
  resultsMessage,
  roundMessage,
  skippedMessage,
  voteCommentText,
  type Rendered,
} from './blocks.js';
import { SerialQueue, type Logger, type SlackApi } from './slackApi.js';

export interface GameMessagesDeps {
  api: SlackApi;
  scheduler: Scheduler;
  logger: Logger;
  hostName: string;
}

/** How often the countdown on round and ballot messages is refreshed. */
const TICK_MS = 10_000;
/** An extra refresh this long before a phase ends. */
const FINAL_TICK_MS = 5_000;

/**
 * One Slack message that is posted once and then updated in place.
 * Updates are coalesced: if several are requested before the queue gets to them,
 * Slack sees one update with the latest state.
 */
class MessageSlot {
  private ts: string | undefined;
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

  refresh(): void {
    if (this.refreshQueued) return;
    this.refreshQueued = true;
    this.queue.enqueue(async () => {
      this.refreshQueued = false;
      if (!this.ts) return; // the post failed; nothing to update
      await this.api.chat.update({ channel: this.channel, ts: this.ts, ...this.render() });
    });
  }

  private async doPost(): Promise<void> {
    const result = await this.api.chat.postMessage({ channel: this.channel, ...this.render() });
    this.ts = result.ts;
  }
}

interface RoundState {
  round: number;
  totalRounds: number;
  letters: string[];
  endsAt: number;
  answeredIds: string[];
  closed: boolean;
  slot: MessageSlot;
}

interface VoteState {
  round: number;
  letters: string[];
  ballot: BallotEntry[];
  endsAt: number;
  votedIds: string[];
  closed: boolean;
  slot: MessageSlot;
}

/**
 * Shows one game in its Slack channel: turns game events into posted and updated messages.
 * All Slack calls go through a serial queue, so messages appear in the order things happened.
 */
export class GameMessages {
  private readonly queue: SerialQueue;
  private readonly unsubscribe: () => void;
  private readonly lobby: MessageSlot;
  private lobbyState: 'open' | 'started' | 'cancelled' = 'open';
  private roundState: RoundState | null = null;
  private voteState: VoteState | null = null;
  private ticks: Cancel[] = [];

  constructor(
    private readonly game: Game,
    private readonly deps: GameMessagesDeps,
  ) {
    this.queue = new SerialQueue((error) => deps.logger.error('Slack call failed', error));
    this.lobby = this.slot(() =>
      lobbyMessage({
        gameId: game.id,
        hostName: deps.hostName,
        players: game.getPlayers(),
        minPlayers: game.settings.minPlayers,
        maxPlayers: game.settings.maxPlayers,
        state: this.lobbyState,
        availableBots: game.availablePersonas().map((p) => ({ id: p.id, label: `${personaDisplayName(p)}: ${p.label}` })),
      }),
    );
    this.unsubscribe = game.subscribe((event) => this.onEvent(event));
  }

  /** Posts the lobby message. Rejects if Slack refuses, for example because the app can't post in the channel. */
  open(): Promise<void> {
    return this.lobby.postNow();
  }

  /** Stops listening to the game and cancels countdown refreshes. Queued Slack calls still run. */
  dispose(): void {
    this.clearTicks();
    this.unsubscribe();
  }

  /** Resolves once every queued Slack call has finished. */
  idle(): Promise<void> {
    return this.queue.idle();
  }

  /** The text of a ballot entry in the current vote, for confirming a vote privately. */
  ballotText(ballotId: string): string | undefined {
    return this.voteState?.ballot.find((b) => b.id === ballotId)?.text;
  }

  private onEvent(event: GameEvent): void {
    switch (event.type) {
      case 'lobbyUpdated':
        this.lobby.refresh();
        break;

      case 'gameStarted':
        this.lobbyState = 'started';
        this.lobby.refresh();
        break;

      case 'roundStarted': {
        const state: RoundState = {
          round: event.round,
          totalRounds: event.totalRounds,
          letters: event.letters,
          endsAt: event.endsAt,
          answeredIds: [],
          closed: false,
          slot: this.slot(() =>
            roundMessage({
              gameId: this.game.id,
              round: state.round,
              totalRounds: state.totalRounds,
              letters: state.letters,
              secondsLeft: this.secondsUntil(state.endsAt),
              answeredNames: state.answeredIds.map((id) => this.nameOf(id)),
              closed: state.closed,
            }),
          ),
        };
        this.roundState = state;
        state.slot.post();
        this.scheduleTicks(state.endsAt, () => state.slot.refresh());
        break;
      }

      case 'answerAccepted':
        if (this.roundState) {
          this.roundState.answeredIds = event.answeredIds;
          this.roundState.slot.refresh();
        }
        break;

      case 'roundSkipped':
        this.closeRound();
        this.post(skippedMessage(event.round, event.letters));
        break;

      case 'votingStarted': {
        this.closeRound();
        const state: VoteState = {
          round: event.round,
          letters: event.letters,
          ballot: event.ballot,
          endsAt: event.endsAt,
          votedIds: [],
          closed: false,
          slot: this.slot(() =>
            ballotMessage({
              gameId: this.game.id,
              round: state.round,
              letters: state.letters,
              ballot: state.ballot,
              secondsLeft: this.secondsUntil(state.endsAt),
              votedNames: state.votedIds.map((id) => this.nameOf(id)),
              closed: state.closed,
            }),
          ),
        };
        this.voteState = state;
        state.slot.post();
        this.scheduleTicks(state.endsAt, () => state.slot.refresh());
        break;
      }

      case 'voteAccepted':
        if (this.voteState) {
          this.voteState.votedIds = event.votedIds;
          this.voteState.slot.refresh();
        }
        break;

      case 'roundResults':
        this.closeVote();
        this.postResults(event);
        break;

      case 'gameOver':
        this.closeRound();
        this.closeVote();
        this.post(gameOverMessage(event.standings, event.winnerIds));
        this.dispose();
        break;

      case 'gameCancelled':
        if (this.lobbyState === 'open') {
          this.lobbyState = 'cancelled';
          this.lobby.refresh();
        } else {
          this.closeRound();
          this.closeVote();
          this.post(cancelledMessage(this.deps.hostName));
        }
        this.dispose();
        break;
    }
  }

  private closeRound(): void {
    const state = this.roundState;
    if (!state || state.closed) return;
    state.closed = true;
    this.clearTicks();
    state.slot.refresh();
  }

  private closeVote(): void {
    const state = this.voteState;
    if (!state || state.closed) return;
    state.closed = true;
    this.clearTicks();
    state.slot.refresh();
  }

  private slot(render: () => Rendered): MessageSlot {
    return new MessageSlot(this.deps.api, this.game.channelId, this.queue, render);
  }

  private post(message: Rendered): void {
    this.queue.enqueue(() => this.deps.api.chat.postMessage({ channel: this.game.channelId, ...message }));
  }

  /** Posts the results, then each vote comment as a thread reply from the bot that wrote it. */
  private postResults(event: EventOf<'roundResults'>): void {
    const message = resultsMessage(
      event.round,
      event.totalRounds,
      event.letters,
      event.score,
      event.standings,
      (id) => this.nameOf(id),
      event.comments.length,
    );
    const answerText = new Map(event.score.answers.map((a) => [a.authorId, a.text]));
    this.queue.enqueue(async () => {
      const { ts } = await this.deps.api.chat.postMessage({ channel: this.game.channelId, ...message });
      if (!ts) return;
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

  /** Refreshes the countdown every 10 seconds, plus once 5 seconds before the end. */
  private scheduleTicks(endsAt: number, refresh: () => void): void {
    this.clearTicks();
    const now = this.deps.scheduler.now();
    const times = new Set<number>();
    for (let t = now + TICK_MS; t < endsAt - FINAL_TICK_MS; t += TICK_MS) times.add(t);
    if (endsAt - FINAL_TICK_MS > now) times.add(endsAt - FINAL_TICK_MS);
    for (const t of times) this.ticks.push(this.deps.scheduler.schedule(t - now, refresh));
  }

  private clearTicks(): void {
    for (const cancel of this.ticks) cancel();
    this.ticks = [];
  }
}

function isScopeError(error: unknown): boolean {
  const code = (error as { data?: { error?: string } } | undefined)?.data?.error;
  return code === 'missing_scope' || code === 'not_allowed_token_type';
}
