import type { Game, Result } from '../game/game.js';
import type { GameManager } from '../game/manager.js';
import type { Scheduler } from '../game/scheduler.js';
import { answerModal, HELP_TEXT, RANDOM_BOT } from './blocks.js';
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
  privateMetadata: string;
  text: string;
}

const GAME_OVER = 'That game is over.';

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
    const { gameId, arg } = decodeValue(input.value);
    const game = this.deps.manager.current;
    if (!game || game.id !== gameId) return GAME_OVER;
    const { userId } = input;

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
      case ACTION.vote: {
        const ballotId = arg ?? '';
        const result = game.vote(userId, ballotId);
        if (!result.ok) return result.error;
        const text = this.session?.messages.ballotText(ballotId);
        return text ? `Your vote for “${text}” is in. You can change it until voting closes.` : 'Your vote is in.';
      }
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
    return errorOf(game.submitAnswer(input.userId, input.text));
  }

  private async startLobby(input: CommandInput): Promise<string | null> {
    const opened = this.deps.manager.openLobby(input.channelId, input.userId);
    if (!opened.ok) return `A game is already running in <#${opened.activeChannelId}>.`;

    const { game } = opened;
    const hostName = await this.names.nameOf(input.userId, input.userName);
    const messages = new GameMessages(game, { ...this.deps, hostName });
    try {
      await messages.open();
    } catch (error) {
      this.deps.logger.error('Could not post the lobby message', error);
      messages.dispose();
      game.cancel(input.userId);
      return "I couldn't post in this channel. If it's private, invite me first with `/invite @Slackronyms`.";
    }
    this.session = { game, messages };
    return null;
  }

  private async openAnswerForm(game: Game, input: ActionInput): Promise<string | null> {
    if (game.phase !== 'answering') return 'Answers are closed right now.';
    if (!game.getPlayer(input.userId)) return "You're not in this game, so you can't answer. You can still watch!";
    await this.deps.api.views.open({
      trigger_id: input.triggerId,
      view: answerModal({
        gameId: game.id,
        round: game.roundNumber,
        letters: game.currentLetters(),
        currentAnswer: game.currentAnswer(input.userId),
        maxLength: game.settings.maxAnswerLength,
      }),
    });
    return null;
  }
}

function errorOf(result: Result): string | null {
  return result.ok ? null : result.error;
}
