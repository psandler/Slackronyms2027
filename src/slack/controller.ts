import type { Game, Result } from '../game/game.js';
import type { GameManager } from '../game/manager.js';
import type { Scheduler } from '../game/scheduler.js';
import { HELP_TEXT, RANDOM_BOT } from './blocks.js';
import { GameMessages } from './gameMessages.js';
import { ACTION, decodeValue } from './ids.js';
import { NameDirectory, type Logger, type SlackApi } from './slackApi.js';

export interface ControllerDeps {
  api: SlackApi;
  manager: GameManager;
  scheduler: Scheduler;
  logger: Logger;
}

export interface CommandInput {
  userId: string;
  userName: string;
  channelId: string;
  text: string;
}

export interface ActionInput {
  actionId: string;
  value: string;
  userId: string;
  userName: string;
  triggerId: string;
}

export interface AnswerInput {
  userId: string;
  viewId?: string;
  privateMetadata: string;
  text: string;
}

/** A message posted in a channel, as Slack's message event describes it. */
export interface ChannelMessageInput {
  channelId: string;
  userId?: string | undefined;
  ts: string;
  /** Set on thread replies (and on a thread's parent, where it equals ts). */
  threadTs?: string | undefined;
  /** Set on edits, deletions, joins, bot messages and other non-chat messages. */
  subtype?: string | undefined;
  /** Set on messages from apps, including this one. */
  botId?: string | undefined;
}

const GAME_OVER = 'That game is over.';
const ROUND_OVER = 'That round is over.';

/**
 * Message subtypes that are still a person posting in the channel: a file, a `/me` message, or a
 * thread reply also sent to the channel. Other subtypes (edits, deletions, joins) don't move the board.
 */
const PERSON_SUBTYPES = new Set(['file_share', 'me_message', 'thread_broadcast']);

/**
 * Turns Slack requests (the slash command, button clicks, the answer form) into game commands.
 * Knows nothing about Bolt: the Bolt wiring in register.ts passes plain inputs in and sends
 * the returned text back to the user privately.
 */
export class SlackController {
  private session: { game: Game; messages: GameMessages } | null = null;
  private readonly names: NameDirectory;

  constructor(private readonly deps: ControllerDeps) {
    this.names = new NameDirectory(deps.api, deps.logger);
  }

  /** The current game's messages, for tests and shutdown. */
  get messages(): GameMessages | null {
    return this.session?.messages ?? null;
  }

  /** Handles `/acro ...`. Returns a private reply, if any. */
  async command(input: CommandInput): Promise<string | null> {
    const sub = input.text.trim().toLowerCase().split(/\s+/)[0] ?? '';
    switch (sub) {
      case 'start':
        return this.startLobby(input);
      case 'stop': {
        const game = this.deps.manager.current;
        if (!game) return "There's no game running.";
        return errorOf(game.cancel(input.userId));
      }
      default:
        return HELP_TEXT;
    }
  }

  /** Handles a button click. Returns a private reply, if any. */
  async action(input: ActionInput): Promise<string | null> {
    const { gameId, arg, round } = decodeValue(input.value);
    const game = this.deps.manager.current;
    if (!game || game.id !== gameId) return GAME_OVER;
    const { userId } = input;
    // Round buttons are matched by game and round, so one from an earlier board can't act on this round.
    if ((input.actionId === ACTION.answer || input.actionId === ACTION.vote) && round !== game.roundNumber) return ROUND_OVER;

    switch (input.actionId) {
      case ACTION.join:
        return errorOf(game.join(userId, await this.names.nameOf(userId, input.userName)));
      case ACTION.leave:
        return errorOf(game.leave(userId));
      case ACTION.addBot:
        return errorOf(arg && arg !== RANDOM_BOT ? game.addBot(userId, arg) : game.addBot(userId));
      case ACTION.start:
        return errorOf(game.start(userId));
      case ACTION.cancel:
        return errorOf(game.cancel(userId));
      case ACTION.answer:
        return this.openAnswerForm(game, input);
      case ACTION.vote:
        // No private confirmation: Slack shows those below the board, burying its buttons.
        // The board's "Voted:" list shows the vote counted.
        return errorOf(game.vote(userId, arg ?? ''));
      default:
        this.deps.logger.error(`Unknown action ${input.actionId}`);
        return null;
    }
  }

  /** Handles the answer form. Returns an error to show on the form, or null if the answer was accepted. */
  submitAnswer(input: AnswerInput): string | null {
    let meta: { gameId?: unknown; round?: unknown };
    try {
      meta = JSON.parse(input.privateMetadata) as typeof meta;
    } catch {
      return GAME_OVER;
    }
    const game = this.deps.manager.current;
    if (!game || game.id !== meta.gameId) return GAME_OVER;
    if (game.roundNumber !== meta.round || game.phase !== 'answering') return 'That round has closed.';
    const error = errorOf(game.submitAnswer(input.userId, input.text));
    if (!error && input.viewId) this.session?.messages.forgetAnswerForm(input.viewId);
    return error;
  }

  /**
   * Someone posted in a channel. A person's top-level message in the game's channel pushes the
   * board up, so the game is told to repost it. Thread replies, edits, deletions and messages
   * from apps (this one included) don't count.
   */
  channelMessage(input: ChannelMessageInput): void {
    if (input.botId || !input.userId) return;
    if (input.subtype && !PERSON_SUBTYPES.has(input.subtype)) return;
    // A thread reply stays in its thread, unless it's also sent to the channel.
    if (input.threadTs && input.threadTs !== input.ts && input.subtype !== 'thread_broadcast') return;
    const session = this.session;
    if (!session || session.game.channelId !== input.channelId || this.deps.manager.current !== session.game) return;
    session.messages.noteChatter();
  }

  /** The player closed the answer form without submitting. */
  answerFormClosed(viewId: string): void {
    this.session?.messages.forgetAnswerForm(viewId);
  }

  private async startLobby(input: CommandInput): Promise<string | null> {
    const opened = this.deps.manager.openLobby(input.channelId, input.userId);
    if (!opened.ok) return `A game is already running in <#${opened.activeChannelId}>.`;

    const { game } = opened;
    const hostName = await this.names.nameOf(input.userId, input.userName);
    // The host may have stopped the game while we looked up their name.
    if (this.deps.manager.current !== game) return null;
    const messages = new GameMessages(game, { ...this.deps, hostName });
    try {
      await messages.open();
    } catch (error) {
      this.deps.logger.error('Could not post the lobby message', error);
      // Cancel first, so a game message that did get posted says the game was stopped.
      game.cancel(input.userId);
      messages.dispose();
      return "I couldn't post in this channel. If it's private, invite me first with `/invite @Slackronyms`.";
    }
    // Stopped while posting: the messages already show that, and must not replace a newer game.
    if (this.deps.manager.current !== game) return null;
    this.session = { game, messages };
    return null;
  }

  private async openAnswerForm(game: Game, input: ActionInput): Promise<string | null> {
    if (game.phase !== 'answering') return 'Answers are closed right now.';
    if (!game.getPlayer(input.userId)) return "You're not in this game, so you can't answer. You can still watch!";
    const messages = this.session?.messages;
    if (!messages) return GAME_OVER;
    const round = game.roundNumber;
    // What the form should say if answering ends before Slack has opened it.
    const closedForm = messages.answerForm(input.userId, true);
    let viewId: string | undefined;
    try {
      viewId = (await this.deps.api.views.open({ trigger_id: input.triggerId, view: messages.answerForm(input.userId) })).view?.id;
    } catch (error) {
      this.deps.logger.error('Could not open the answer form', error);
      return "I couldn't open the answer form. Please click *Submit answer* again.";
    }
    if (!viewId) return null;
    if (game.roundNumber === round && game.phase === 'answering') {
      messages.trackAnswerForm(viewId, input.userId);
    } else {
      // Answering ended while the form was opening: show it closed rather than counting down.
      this.deps.api.views.update({ view_id: viewId, view: closedForm }).catch(() => undefined);
    }
    return null;
  }
}

function errorOf(result: Result): string | null {
  return result.ok ? null : result.error;
}
