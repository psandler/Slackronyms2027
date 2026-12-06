import { App, LogLevel } from '@slack/bolt';
import { loadConfig } from './config.js';
import { BotDriver } from './game/bots.js';
import { Game } from './game/game.js';
import { GameManager } from './game/manager.js';
import { mathRandom } from './game/random.js';
import { realScheduler } from './game/scheduler.js';
import { SlackController } from './slack/controller.js';
import { registerHandlers } from './slack/register.js';

const config = loadConfig();

const app = new App({
  token: config.botToken,
  appToken: config.appToken,
  socketMode: true,
  logLevel: LogLevel.INFO,
});

const logger = { error: (...args: unknown[]) => app.logger.error(...args) };

const manager = new GameManager((channelId, hostId) => {
  const game = new Game(channelId, hostId, {
    scheduler: realScheduler,
    random: mathRandom,
    onListenerError: (error) => logger.error('Game event listener failed', error),
  });
  new BotDriver(game, { scheduler: realScheduler, random: mathRandom });
  return game;
});

const controller = new SlackController({ api: app.client, manager, scheduler: realScheduler, logger });
registerHandlers(app, controller);

await app.start();
app.logger.info('Slackronyms is running (Socket Mode).');
