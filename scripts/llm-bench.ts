/**
 * Benchmarks local LLMs as Slackronyms bots, through the OpenAI-compatible API that
 * LM Studio (default, http://localhost:1234/v1) and Ollama (http://localhost:11434/v1) serve.
 * Not part of the game: it answers "is an LLM bot fast enough and good enough?"
 *
 *   npm run bench:llm -- --model qwen/qwen3-4b-2507 --runs 30
 *
 * Run without --model to list the models the server offers.
 *
 * For each model it measures:
 *   - first request: includes loading the model if it isn't loaded yet
 *     (for a true cold start, unload it first: `lms unload --all`)
 *   - answering, in three modes, checked with the game's own checkAnswer:
 *       free:       "reply with just the phrase"
 *       candidates: ask for 5 phrases as JSON, keep the first valid one
 *       pattern:    a JSON schema whose regex forces each word's first letter
 *   - voting: pick the funniest of 5 ballot entries, as JSON
 *   - burst: 8 answer requests at once, as in a game with 8 bots
 *
 * Options: --model (repeatable), --runs (default 30), --url (default
 * http://localhost:1234/v1), --seed (default 2027), --samples (default 8),
 * --no-think (sends reasoning_effort "none"; needed for models that think by default,
 * such as Qwen3.5, which otherwise spend hundreds of tokens reasoning before each answer).
 */
import { parseArgs } from 'node:util';
import { checkAnswer, generateLetters } from '../src/game/letters.js';
import { seededRandom, type Random } from '../src/game/random.js';
import { defaultSettings } from '../src/game/settings.js';
import { defaultWordBank } from '../src/game/wordBank.js';
import { createLlmClient, parseJson, type ChatResult } from '../src/llm/client.js';

const { values: opts } = parseArgs({
  options: {
    model: { type: 'string', multiple: true },
    runs: { type: 'string', default: '30' },
    url: { type: 'string', default: 'http://localhost:1234/v1' },
    seed: { type: 'string', default: '2027' },
    samples: { type: 'string', default: '8' },
    'no-think': { type: 'boolean', default: false },
  },
});

const RUNS = Number(opts.runs);
const SAMPLES = Number(opts.samples);
const TIMEOUT_MS = 120_000;
const MAX_LEN = defaultSettings.maxAnswerLength;

// ---- Client ----

const llm = createLlmClient({ baseUrl: opts.url, noThink: opts['no-think'], timeoutMs: TIMEOUT_MS });
const BASE_URL = llm.baseUrl;
const listModels = llm.listModels;
const chat = (model: string, system: string, user: string, schema?: object, temperature = 0.9): Promise<ChatResult> =>
  llm.chat(model, system, user, { temperature, ...(schema ? { schema } : {}) });

// ---- Prompts ----

const PLAYER_SYSTEM = [
  'You are a witty player in Acrophobia, a party game.',
  'You get some letters and write a funny, clever phrase whose words start with those letters, in order.',
  'Use exactly one word per letter: no extra words, no missing words.',
].join(' ');

const VOTER_SYSTEM = 'You are a player in Acrophobia, a party game. You judge which answer is the funniest and most clever.';

const showLetters = (letters: readonly string[]) => letters.join(' ');

type Mode = 'free' | 'candidates' | 'pattern';

/** One answer attempt. Returns the answer text it produced (maybe invalid). */
async function answer(model: string, mode: Mode, letters: string[]): Promise<{ text: string; result: ChatResult }> {
  const shown = showLetters(letters);
  switch (mode) {
    case 'free': {
      const result = await chat(model, PLAYER_SYSTEM, `Letters: ${shown}\nReply with only the phrase.`);
      return { text: firstLine(result.content), result };
    }
    case 'candidates': {
      const format = {
        type: 'object',
        properties: { answers: { type: 'array', items: { type: 'string' }, minItems: 5, maxItems: 5 } },
        required: ['answers'],
        additionalProperties: false,
      };
      const result = await chat(model, PLAYER_SYSTEM, `Letters: ${shown}\nWrite 5 different phrases. Reply as JSON.`, format);
      const candidates = parseJson<{ answers?: unknown }>(result.content)?.answers;
      const list = Array.isArray(candidates) ? candidates.filter((c): c is string => typeof c === 'string') : [];
      const valid = list.find((c) => checkAnswer(letters, c, MAX_LEN).ok);
      return { text: valid ?? list[0] ?? result.content, result };
    }
    case 'pattern': {
      const word = (l: string) => `[${l.toUpperCase()}${l.toLowerCase()}][A-Za-z'-]*`;
      const format = {
        type: 'object',
        properties: { answer: { type: 'string', pattern: `^${letters.map(word).join(' ')}$` } },
        required: ['answer'],
        additionalProperties: false,
      };
      const result = await chat(model, PLAYER_SYSTEM, `Letters: ${shown}\nReply as JSON.`, format);
      const text = parseJson<{ answer?: unknown }>(result.content)?.answer;
      return { text: typeof text === 'string' ? text : result.content, result };
    }
  }
}

async function vote(model: string, letters: string[], ballot: string[]): Promise<{ choice: number | undefined; result: ChatResult }> {
  const numbered = ballot.map((b, i) => `${i + 1}. ${b}`).join('\n');
  const format = {
    type: 'object',
    properties: { choice: { type: 'integer', enum: ballot.map((_, i) => i + 1) } },
    required: ['choice'],
    additionalProperties: false,
  };
  const result = await chat(
    model,
    VOTER_SYSTEM,
    `Letters: ${showLetters(letters)}\nAnswers:\n${numbered}\nWhich number is the funniest? Reply as JSON.`,
    format,
    0.7,
  );
  const choice = parseJson<{ choice?: unknown }>(result.content)?.choice;
  return { choice: typeof choice === 'number' && choice >= 1 && choice <= ballot.length ? choice : undefined, result };
}

function firstLine(text: string): string {
  const line = text.split('\n').find((l) => l.trim()) ?? '';
  return line.trim().replace(/^["'*_]+|["'*_.!]+$/g, '');
}


// ---- Stats and output ----

function percentile(values: number[], p: number): number {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? NaN;
}

const ms = (n: number) => (Number.isFinite(n) ? `${Math.round(n)} ms` : 'n/a');
const pct = (n: number, of: number) => (of ? `${Math.round((100 * n) / of)}%` : 'n/a');

interface ModeStats {
  valid: number;
  errors: number;
  latencies: number[];
  speeds: number[];
  samples: string[];
}

function letterSets(random: Random, count: number): string[][] {
  return Array.from({ length: count }, (_, i) =>
    generateLetters(defaultSettings.letterSequence[i % defaultSettings.letterSequence.length] ?? 3, defaultSettings.letterPool, random),
  );
}

async function benchModel(model: string): Promise<void> {
  console.log(`\n=== ${model} ===`);
  const random = seededRandom(Number(opts.seed));
  const sets = letterSets(random, RUNS);

  // First request (loads the model if needed)
  try {
    const cold = await chat(model, 'Reply with OK.', 'Ready?', undefined, 0);
    console.log(`First request (includes loading, if the model wasn't loaded): ${ms(cold.wallMs)}`);
  } catch (error) {
    console.log(`Could not reach the model: ${(error as Error).message}`);
    return;
  }

  // Answering
  const modes: Mode[] = ['free', 'candidates', 'pattern'];
  console.log(`\nAnswering, ${RUNS} letter sets per mode (3/4/5 letters):`);
  console.log('mode        valid   median    p90       tokens/s');
  const allSamples: Record<Mode, string[]> = { free: [], candidates: [], pattern: [] };
  for (const mode of modes) {
    const stats: ModeStats = { valid: 0, errors: 0, latencies: [], speeds: [], samples: [] };
    for (const letters of sets) {
      try {
        const { text, result } = await answer(model, mode, letters);
        stats.latencies.push(result.wallMs);
        if (result.tokensPerSec) stats.speeds.push(result.tokensPerSec);
        const ok = checkAnswer(letters, text, MAX_LEN).ok;
        if (ok) stats.valid++;
        if (stats.samples.length < SAMPLES) stats.samples.push(`${ok ? '✓' : '✗'} ${showLetters(letters)} → ${text}`);
      } catch {
        stats.errors++;
      }
    }
    allSamples[mode] = stats.samples;
    const speed = stats.speeds.length ? Math.round(stats.speeds.reduce((a, b) => a + b, 0) / stats.speeds.length) : NaN;
    console.log(
      `${mode.padEnd(11)} ${pct(stats.valid, RUNS).padEnd(7)} ${ms(percentile(stats.latencies, 50)).padEnd(9)} ${ms(percentile(stats.latencies, 90)).padEnd(9)} ${Number.isFinite(speed) ? speed : 'n/a'}${stats.errors ? `   (${stats.errors} errors)` : ''}`,
    );
  }
  for (const mode of modes) {
    console.log(`\nSample answers (${mode}):`);
    for (const s of allSamples[mode]) console.log(`  ${s}`);
  }

  // Voting
  const voteLatencies: number[] = [];
  let validVotes = 0;
  const picks: string[] = [];
  for (const letters of sets) {
    const ballot = Array.from({ length: 5 }, () => letters.map((l) => defaultWordBank.wordFor(l, random)).join(' '));
    try {
      const { choice, result } = await vote(model, letters, ballot);
      voteLatencies.push(result.wallMs);
      if (choice !== undefined) {
        validVotes++;
        picks.push(String(choice));
      }
    } catch {
      // counted as invalid
    }
  }
  const spread = [1, 2, 3, 4, 5].map((n) => `${n}:${picks.filter((p) => p === String(n)).length}`).join(' ');
  console.log(
    `\nVoting: ${pct(validVotes, RUNS)} valid, median ${ms(percentile(voteLatencies, 50))}, p90 ${ms(percentile(voteLatencies, 90))}. Picks by position ${spread} (a heavy lean to one position means it isn't really judging).`,
  );

  // Burst: 8 bots answering at once
  const burstLetters = letterSets(random, 8);
  const started = performance.now();
  const burst = await Promise.allSettled(burstLetters.map((letters) => answer(model, 'pattern', letters)));
  const burstMs = performance.now() - started;
  const slowest = Math.max(...burst.map((b) => (b.status === 'fulfilled' ? b.value.result.wallMs : NaN)).filter(Number.isFinite));
  console.log(
    `Burst: 8 answers at once took ${ms(burstMs)} (slowest single ${ms(slowest)}). Bots have 3–15 s, so under ~3 s is comfortable.`,
  );
}

const available = await listModels().catch((error: unknown) => {
  console.error(`Can't reach ${BASE_URL}: ${(error as Error).message}. Is the LM Studio server running (lms server start)?`);
  process.exit(1);
});
const models = opts.model ?? [];
if (models.length === 0) {
  console.log(`Models on ${BASE_URL}:\n${available.map((m) => `  ${m}`).join('\n')}`);
  console.log('\nRun: npm run bench:llm -- --model <id> [--model <id>…] [--runs 30]');
  process.exit(0);
}
for (const model of models) await benchModel(model);
console.log('\nDone. The game\'s answer rules come from src/game/letters.ts, so "valid" means the game would accept it.');
