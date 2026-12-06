import { App, LogLevel } from '@slack/bolt';
import { loadConfig } from './config.js';
import { BotDriver } from './game/bots.js';
import { Game } from './game/game.js';
import { GameManager } from './game/manager.js';
import { mathRandom } from './game/random.js';
import { realScheduler } from './game/scheduler.js';
import { createLlmClient } from './llm/client.js';
import { LlmBrain } from './llm/llmBrain.js';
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

// LLM bots, if configured. Any LLM failure falls back to the word list, so games never stall.
const llm = config.llm;
const llmClient = llm ? createLlmClient({ baseUrl: llm.baseUrl, noThink: llm.noThink, timeoutMs: 30_000 }) : null;
const brain = llm && llmClient ? new LlmBrain({ client: llmClient, model: llm.model, random: mathRandom }) : undefined;

const manager = new GameManager((channelId, hostId) => {
  const game = new Game(channelId, hostId, {
    scheduler: realScheduler,
    random: mathRandom,
    onListenerError: (error) => logger.error('Game event listener failed', error),
  });
  new BotDriver(game, {
    scheduler: realScheduler,
    random: mathRandom,
    ...(brain ? { brain } : {}),
    onBrainError: (error) => app.logger.warn(`LLM bot fell back to the word list: ${(error as Error).message}`),
  });
  return game;
});

const controller = new SlackController({ api: app.client, manager, scheduler: realScheduler, logger });
registerHandlers(app, controller);

await app.start();
app.logger.info('Slackronyms is running (Socket Mode).');

if (llm && llmClient) {
  // Load the model now, so the first bot answer isn't slowed down by it.
  const started = Date.now();
  llmClient
    .chat(llm.model, 'Reply with OK.', 'Ready?', { maxTokens: 5 })
    .then(() => app.logger.info(`LLM bots ready: ${llm.model} (${Date.now() - started} ms to load)`))
    .catch((error: unknown) =>
      app.logger.warn(`LLM bots unavailable, using the word list until ${llm.baseUrl} answers: ${(error as Error).message}`),
    );
} else {
  app.logger.info('Bots use the word list (set LLM_BASE_URL in .env for LLM bots).');
}
