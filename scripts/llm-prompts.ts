/**
 * Compares prompt styles for LLM bots, then plays one full demo round.
 * Not part of the game: it answers "which prompt makes the funniest bots?"
 *
 *   npm run llm:prompts -- --model qwen/qwen3.5-9b --no-think
 *
 * Part 1 runs every letter set through four prompt styles (all with the letter pattern enforced):
 *   baseline:  the bare one-sentence prompt the benchmark uses
 *   examples:  example answers, and a request for a phrase that makes sense
 *   persona:   examples, plus a comic persona per bot
 *   best-of-5: examples and persona, 5 answers, then the model picks its funniest
 * Part 2 plays one round: 8 persona bots answer, then each votes (with a reason) on its
 * own shuffled ballot, and the round is scored with the game's scoring rules.
 *
 * Options: --model (required), --url (default http://localhost:1234/v1), --no-think,
 * --runs (letter sets in part 1, default 12), --seed (default 2027), --skip-compare.
 */
import { parseArgs } from 'node:util';
import { BOT_NAMES } from '../src/game/botNames.js';
import { checkAnswer, generateLetters } from '../src/game/letters.js';
import { pick, seededRandom, shuffle, type Random } from '../src/game/random.js';
import { scoreRound } from '../src/game/scoring.js';
import { defaultSettings } from '../src/game/settings.js';
import { defaultWordBank } from '../src/game/wordBank.js';
import { createLlmClient, parseJson } from '../src/llm/client.js';

const { values: opts } = parseArgs({
  options: {
    model: { type: 'string' },
    url: { type: 'string', default: 'http://localhost:1234/v1' },
    'no-think': { type: 'boolean', default: false },
    runs: { type: 'string', default: '12' },
    seed: { type: 'string', default: '2027' },
    'skip-compare': { type: 'boolean', default: false },
  },
});
if (!opts.model) {
  console.error('Usage: npm run llm:prompts -- --model <id> [--no-think] [--runs 12]');
  process.exit(1);
}
const MODEL = opts.model;
const llm = createLlmClient({ baseUrl: opts.url, noThink: opts['no-think'] });
const MAX_LEN = defaultSettings.maxAnswerLength;

// ---- Prompt pieces ----

const BARE_SYSTEM = [
  'You are a witty player in Acrophobia, a party game.',
  'You get some letters and write a funny, clever phrase whose words start with those letters, in order.',
  'Use exactly one word per letter: no extra words, no missing words.',
].join(' ');

const EXAMPLES = [
  'C A T → Cardio Avoided Today',
  'P W N → Pigeons Want Nachos',
  'L O S T → Llamas Organize Secret Tango',
  'B Y O B → Bring Your Own Bagpipes',
  'M T W F → Mondays Taste Weirdly Fishy',
  'D R A M A → Dad Refuses All Modern Apps',
];

const COACHED_SYSTEM = [
  'You are a witty player in Acrophobia, a party game.',
  'You get some letters and write a phrase whose words start with those letters, in order, one word per letter.',
  'The best answers read like a tiny story, a headline or a confession: they make sense, and they have a twist.',
  'Random lists of words are boring and lose.',
  `Examples of great answers:\n${EXAMPLES.join('\n')}`,
].join('\n');

const PERSONAS = [
  "a pun lover who can't resist wordplay",
  'a deadpan office worker with dry, mundane humor',
  'a chaos gremlin who loves absurd, surreal images',
  'a food critic who makes everything about food',
  'an overdramatic Shakespearean actor',
  'a conspiracy theorist who sees plots everywhere',
  'a wholesome grandma',
  'an excitable sports commentator',
];

const withPersona = (persona: string) => `${COACHED_SYSTEM}\nYour comic style: you are ${persona}.`;

/** Forces each word's first letter, and caps word length so the model can't run on forever. */
function answerPattern(letters: readonly string[]): string {
  const word = (l: string) => `[${l.toUpperCase()}${l.toLowerCase()}][A-Za-z'-]{0,14}`;
  return `^${letters.map(word).join(' ')}[.!?]?$`;
}

const show = (letters: readonly string[]) => letters.join(' ');

// ---- Answering ----

interface Answer {
  text: string;
  ms: number;
}

async function oneAnswer(system: string, letters: string[]): Promise<Answer> {
  const schema = {
    type: 'object',
    properties: { answer: { type: 'string', pattern: answerPattern(letters) } },
    required: ['answer'],
    additionalProperties: false,
  };
  const r = await llm.chat(MODEL, system, `Letters: ${show(letters)}\nReply as JSON.`, { schema });
  const text = parseJson<{ answer?: unknown }>(r.content)?.answer;
  return { text: typeof text === 'string' ? text : r.content, ms: r.wallMs };
}

async function bestOfFive(system: string, letters: string[], random: Random): Promise<Answer> {
  const schema = {
    type: 'object',
    properties: {
      answers: { type: 'array', items: { type: 'string', pattern: answerPattern(letters) }, minItems: 5, maxItems: 5 },
    },
    required: ['answers'],
    additionalProperties: false,
  };
  const gen = await llm.chat(MODEL, system, `Letters: ${show(letters)}\nWrite 5 different answers. Reply as JSON.`, {
    schema,
    maxTokens: 300,
  });
  const raw = parseJson<{ answers?: unknown }>(gen.content)?.answers;
  const candidates = (Array.isArray(raw) ? raw : []).filter(
    (a): a is string => typeof a === 'string' && checkAnswer(letters, a, MAX_LEN).ok,
  );
  if (candidates.length <= 1) return { text: candidates[0] ?? gen.content, ms: gen.wallMs };

  const order = shuffle(random, candidates);
  const pickSchema = {
    type: 'object',
    properties: { choice: { type: 'integer', enum: order.map((_, i) => i + 1) } },
    required: ['choice'],
    additionalProperties: false,
  };
  const judge = await llm.chat(
    MODEL,
    system,
    `Letters: ${show(letters)}\nYour drafts:\n${order.map((a, i) => `${i + 1}. ${a}`).join('\n')}\nWhich draft is funniest? Reply as JSON.`,
    { schema: pickSchema, temperature: 0.3 },
  );
  const choice = parseJson<{ choice?: unknown }>(judge.content)?.choice;
  const text = typeof choice === 'number' ? order[choice - 1] : undefined;
  return { text: text ?? order[0] ?? '', ms: gen.wallMs + judge.wallMs };
}

// ---- Part 1: compare prompt styles ----

type Style = 'baseline' | 'examples' | 'persona' | 'best-of-5';
const STYLES: Style[] = ['baseline', 'examples', 'persona', 'best-of-5'];

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? NaN;
}

async function compare(): Promise<void> {
  const random = seededRandom(Number(opts.seed));
  const sets = Array.from({ length: Number(opts.runs) }, (_, i) =>
    generateLetters(defaultSettings.letterSequence[i % 3] ?? 3, defaultSettings.letterPool, random),
  );
  const results: Record<Style, Answer[]> = { baseline: [], examples: [], persona: [], 'best-of-5': [] };

  for (const [i, letters] of sets.entries()) {
    const persona = PERSONAS[i % PERSONAS.length] ?? PERSONAS[0]!;
    for (const style of STYLES) {
      try {
        const answer =
          style === 'baseline'
            ? await oneAnswer(BARE_SYSTEM, letters)
            : style === 'examples'
              ? await oneAnswer(COACHED_SYSTEM, letters)
              : style === 'persona'
                ? await oneAnswer(withPersona(persona), letters)
                : await bestOfFive(withPersona(persona), letters, random);
        results[style].push(answer);
      } catch (error) {
        results[style].push({ text: `(error: ${(error as Error).message})`, ms: NaN });
      }
    }
  }

  console.log(`\n=== Part 1: prompt styles, ${sets.length} letter sets, model ${MODEL} ===\n`);
  console.log('style       valid   median time');
  for (const style of STYLES) {
    const valid = results[style].filter((a, i) => checkAnswer(sets[i]!, a.text, MAX_LEN).ok).length;
    const times = results[style].map((a) => a.ms).filter(Number.isFinite);
    console.log(`${style.padEnd(11)} ${`${Math.round((100 * valid) / sets.length)}%`.padEnd(7)} ${Math.round(median(times))} ms`);
  }

  console.log('\nSide by side (persona in brackets; ✗ = fails the letter check):');
  for (const [i, letters] of sets.entries()) {
    console.log(`\n${show(letters)}   [${PERSONAS[i % PERSONAS.length]}]`);
    for (const style of STYLES) {
      const a = results[style][i]!;
      const mark = checkAnswer(letters, a.text, MAX_LEN).ok ? ' ' : '✗';
      console.log(`  ${mark} ${style.padEnd(10)} ${a.text}`);
    }
  }
}

// ---- Part 2: a full demo round ----

async function demoRound(): Promise<void> {
  const random = seededRandom(Number(opts.seed) + 1);
  const letters = generateLetters(4, defaultSettings.letterPool, random);
  const bots = BOT_NAMES.map((name, i) => ({ id: `bot-${i + 1}`, name, persona: PERSONAS[i % PERSONAS.length]! }));

  console.log(`\n=== Part 2: a full round, letters ${show(letters)} ===\n`);
  console.log('Answers (in the order they came in):');
  const answers: { authorId: string; text: string; submittedAt: number }[] = [];
  for (const [i, bot] of bots.entries()) {
    let text: string;
    let note = '';
    try {
      text = (await oneAnswer(withPersona(bot.persona), letters)).text;
    } catch {
      text = '';
    }
    if (!checkAnswer(letters, text, MAX_LEN).ok) {
      note = `   (LLM gave "${text.slice(0, 40)}", fell back to the word list)`;
      text = letters.map((l) => defaultWordBank.wordFor(l, random)).join(' ');
    }
    answers.push({ authorId: bot.id, text, submittedAt: i });
    console.log(`  ${bot.name.padEnd(17)} [${bot.persona}]\n      ${text}${note}`);
  }

  console.log('\nVotes (each bot sees its own shuffled ballot, without its own answer):');
  const votes = new Map<string, string>();
  for (const bot of bots) {
    const ballot = shuffle(
      random,
      answers.filter((a) => a.authorId !== bot.id),
    );
    const schema = {
      type: 'object',
      properties: {
        choice: { type: 'integer', enum: ballot.map((_, i) => i + 1) },
        reason: { type: 'string', maxLength: 120 },
      },
      required: ['choice', 'reason'],
      additionalProperties: false,
    };
    const system = `You are a player in Acrophobia, a party game, voting for the funniest answer. Your comic taste: you are ${bot.persona}.`;
    const user = `Letters: ${show(letters)}\nAnswers:\n${ballot.map((a, i) => `${i + 1}. ${a.text}`).join('\n')}\nVote for the one you find funniest, and give a one-sentence reason in character. Reply as JSON.`;
    try {
      const r = await llm.chat(MODEL, system, user, { schema, temperature: 0.7 });
      const parsed = parseJson<{ choice?: unknown; reason?: unknown }>(r.content);
      const chosen = typeof parsed?.choice === 'number' ? ballot[parsed.choice - 1] : undefined;
      if (chosen) {
        votes.set(bot.id, chosen.authorId);
        console.log(`  ${bot.name.padEnd(17)} → "${chosen.text}"\n      ${String(parsed?.reason ?? '')}`);
        continue;
      }
    } catch {
      // falls through to a random vote
    }
    const fallback = pick(random, ballot);
    votes.set(bot.id, fallback.authorId);
    console.log(`  ${bot.name.padEnd(17)} → "${fallback.text}"   (no valid vote from the LLM; picked at random)`);
  }

  const score = scoreRound({
    letterCount: letters.length,
    answers,
    votes,
    speedBonus: defaultSettings.speedBonus,
    votedForWinnerBonus: defaultSettings.votedForWinnerBonus,
  });
  const nameOf = (id: string) => bots.find((b) => b.id === id)?.name ?? id;
  console.log('\nResults (scored with the game\'s rules):');
  for (const a of score.answers) {
    const marks = `${a.isWinner ? '🏆' : '  '}${a.isFastest ? '⚡' : '  '}`;
    const total = score.pointsByPlayer.get(a.authorId) ?? 0;
    console.log(`  ${marks} ${String(total).padStart(2)} pts  ${String(a.votes)} votes  ${nameOf(a.authorId).padEnd(17)} ${a.text}`);
  }
}

if (!opts['skip-compare']) await compare();
await demoRound();
