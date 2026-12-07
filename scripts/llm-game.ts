/**
 * Plays a whole game with 8 LLM persona bots on the real clock, without Slack, and prints
 * each round: answers, points, and the bots' vote comments. Uses the game's own code
 * (Game, BotDriver, LlmBrain), so it shows what a Slack game would.
 *
 *   npm run llm:game -- --model qwen/qwen3.5-9b --no-think
 *
 * Options: --model (required), --url (default http://localhost:1234/v1), --no-think, --bots (default 8).
 */
import { parseArgs } from 'node:util';
import { BotDriver } from '../src/game/bots.js';
import { Game } from '../src/game/game.js';
import { mathRandom } from '../src/game/random.js';
import { realScheduler } from '../src/game/scheduler.js';
import { createLlmClient } from '../src/llm/client.js';
import { LlmBrain } from '../src/llm/llmBrain.js';

const { values: opts } = parseArgs({
  options: {
    model: { type: 'string' },
    url: { type: 'string', default: 'http://localhost:1234/v1' },
    'no-think': { type: 'boolean', default: false },
    bots: { type: 'string', default: '8' },
  },
});
if (!opts.model) {
  console.error('Usage: npm run llm:game -- --model <id> [--no-think] [--bots 8]');
  process.exit(1);
}

const client = createLlmClient({ baseUrl: opts.url, noThink: opts['no-think'], timeoutMs: 30_000 });
const brain = new LlmBrain({ client, model: opts.model, random: mathRandom });
const game = new Game('C_LOCAL', 'HOST', { scheduler: realScheduler, random: mathRandom });
let fallbacks = 0;
new BotDriver(game, {
  scheduler: realScheduler,
  random: mathRandom,
  brain,
  onBrainError: (error) => {
    fallbacks++;
    console.log(`  (fallback to the word list: ${(error as Error).message.slice(0, 120)})`);
  },
});

const started = Date.now();
const elapsed = () => `${((Date.now() - started) / 1000).toFixed(1)}s`;
const nameOf = (id: string) => game.getPlayer(id)?.name ?? id;
let phaseStart = Date.now();

const done = new Promise<void>((resolve) => {
  game.subscribe((event) => {
    switch (event.type) {
      case 'roundStarted':
        phaseStart = Date.now();
        console.log(`\n=== Round ${event.round}: ${event.letters.join(' ')}   [${elapsed()}]`);
        break;
      case 'votingStarted':
        console.log(`  all answers in after ${((Date.now() - phaseStart) / 1000).toFixed(1)}s`);
        phaseStart = Date.now();
        break;
      case 'roundResults': {
        console.log(`  all votes in after ${((Date.now() - phaseStart) / 1000).toFixed(1)}s\n`);
        for (const a of event.score.answers) {
          const marks = `${a.isWinner ? '🏆' : '  '}${a.isFastest ? '⚡' : '  '}`;
          const total = event.score.pointsByPlayer.get(a.authorId) ?? 0;
          console.log(`  ${marks} ${String(total).padStart(2)} pts ${a.votes} votes  ${nameOf(a.authorId).padEnd(24)} ${a.text}`);
        }
        console.log('\n  Comments (the results thread):');
        const textOf = new Map(event.score.answers.map((a) => [a.authorId, a.text]));
        for (const c of event.comments) console.log(`    ${nameOf(c.voterId)} → “${textOf.get(c.authorId)}”\n        ${c.text}`);
        break;
      }
      case 'gameOver':
        console.log(`\n=== Game over [${elapsed()}]. Winner: ${event.winnerIds.map(nameOf).join(' and ')}`);
        for (const s of event.standings) console.log(`  ${String(s.score).padStart(3)}  ${s.name}`);
        console.log(`\nLLM fallbacks: ${fallbacks}`);
        resolve();
        break;
    }
  });
});

const { minPlayers, maxPlayers } = game.settings;
const botCount = Number(opts.bots);
if (!Number.isInteger(botCount) || botCount < minPlayers || botCount > maxPlayers) {
  console.error(`--bots must be a whole number from ${minPlayers} to ${maxPlayers} (got "${opts.bots}").`);
  process.exit(1);
}
for (let i = 0; i < botCount; i++) game.addBot('HOST');
console.log(`Bots: ${game.getPlayers().map((p) => p.name).join(', ')}`);
const startResult = game.start('HOST');
if (!startResult.ok) {
  console.error(`Couldn't start: ${startResult.error}`);
  process.exit(1);
}
await done;
