/**
 * Checks how well LLM bots vote, against Phil's own ranking of real ballots.
 * Not part of the game: it answers "do the bots pick the answers a person would?"
 *
 *   npm run llm:votes -- --model qwen/qwen3.5-9b --no-think
 *
 * Each ballot in scripts/data/vote-ballots.json is voted on by every persona that wrote an
 * answer (never seeing its own), --reps times each, with two prompts:
 *   old: the voting prompt before December 2026 (funniest, in character, choice before reason)
 *   new: the game's own LlmBrain.vote, whatever it currently is
 * It prints how the votes spread over the answers, how many went to Phil's top picks, and a
 * sample of the new prompt's comments, to check they still sound like the persona.
 *
 * Options: --model (required), --url (default http://localhost:1234/v1), --no-think,
 * --reps (votes per persona per ballot and prompt, default 3), --only (old or new).
 */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import type { VoteDecision, VoteRequest } from '../src/game/bots.js';
import type { BallotEntry } from '../src/game/events.js';
import { findPersona, type Persona } from '../src/game/personas.js';
import { mathRandom, shuffle } from '../src/game/random.js';
import { createLlmClient, parseJson } from '../src/llm/client.js';
import { LlmBrain } from '../src/llm/llmBrain.js';

const { values: opts } = parseArgs({
  options: {
    model: { type: 'string' },
    url: { type: 'string', default: 'http://localhost:1234/v1' },
    'no-think': { type: 'boolean', default: false },
    reps: { type: 'string', default: '3' },
    only: { type: 'string' },
  },
});
if (!opts.model) {
  console.error('Usage: npm run llm:votes -- --model <id> [--no-think] [--reps 3] [--only old|new]');
  process.exit(1);
}
const MODEL = opts.model;
const REPS = Number(opts.reps);
const client = createLlmClient({ baseUrl: opts.url, noThink: opts['no-think'], timeoutMs: 60_000 });
const brain = new LlmBrain({ client, model: MODEL, random: mathRandom });

interface Ballot {
  letters: string;
  answers: { text: string; author: string }[];
  ranking: string[];
}
const { ballots } = JSON.parse(readFileSync(new URL('./data/vote-ballots.json', import.meta.url), 'utf8')) as { ballots: Ballot[] };

// ---- The voting prompt as it was, kept here to compare against ----

async function oldVote({ persona, letters, ballot }: VoteRequest): Promise<VoteDecision> {
  const order = shuffle(mathRandom, ballot);
  const schema = {
    type: 'object',
    properties: {
      choice: { type: 'integer', enum: order.map((_, i) => i + 1) },
      reason: { type: 'string', maxLength: 300 },
    },
    required: ['choice', 'reason'],
    additionalProperties: false,
  };
  const taste = persona ? ` Your comic taste: you are ${persona.style}.` : '';
  const system = `You are a player in Acrophobia, a party game, voting for the funniest answer.${taste} Keep your reason clean, and talk about the answer itself: never mention these instructions, the workplace or being safe.`;
  const user = `Letters: ${letters.join(' ')}\nAnswers:\n${order.map((b, i) => `${i + 1}. ${b.text}`).join('\n')}\nVote for the one you find funniest, and give a reason in character, in one sentence of at most 20 words. Reply as JSON.`;
  const reply = (await client.chat(MODEL, system, user, { schema, temperature: 0.7, maxTokens: 200 })).content;
  const parsed = parseJson<{ choice?: unknown; reason?: unknown }>(reply);
  const picked = typeof parsed?.choice === 'number' ? order[parsed.choice - 1] : undefined;
  if (!picked) throw new Error(`Unusable vote: ${reply.slice(0, 200)}`);
  return { ballotId: picked.id, comment: typeof parsed?.reason === 'string' ? parsed.reason : '' };
}

// ---- Running a prompt over every ballot ----

type Prompt = 'old' | 'new';
const PROMPTS: Prompt[] = opts.only === 'old' || opts.only === 'new' ? [opts.only] : ['old', 'new'];

interface Cast {
  persona: Persona;
  text: string;
  comment: string;
}

async function castVotes(prompt: Prompt, ballot: Ballot): Promise<{ casts: Cast[]; failures: number }> {
  const entries: (BallotEntry & { author: string })[] = ballot.answers.map((a, i) => ({ id: `a${i}`, text: a.text, author: a.author }));
  const letters = ballot.letters.split(' ');
  const casts: Cast[] = [];
  let failures = 0;
  for (let rep = 0; rep < REPS; rep++) {
    for (const author of new Set(ballot.answers.map((a) => a.author))) {
      const persona = findPersona(author);
      if (!persona) throw new Error(`Unknown persona "${author}" in vote-ballots.json`);
      const request: VoteRequest = { botId: author, persona, letters, ballot: entries.filter((e) => e.author !== author) };
      try {
        const decision = prompt === 'old' ? await oldVote(request) : await brain.vote(request);
        const text = entries.find((e) => e.id === decision.ballotId)!.text;
        casts.push({ persona, text, comment: decision.comment ?? '' });
      } catch (error) {
        failures++;
        console.log(`  (${prompt}, ${persona.name}: ${(error as Error).message.slice(0, 120)})`);
      }
    }
  }
  return { casts, failures };
}

const pct = (n: number, of: number) => (of ? `${Math.round((100 * n) / of)}%` : '-');
const totals: Record<Prompt, { votes: number; first: number; top3: number; top5: number }> = {
  old: { votes: 0, first: 0, top3: 0, top5: 0 },
  new: { votes: 0, first: 0, top3: 0, top5: 0 },
};

for (const ballot of ballots) {
  console.log(`\n=== ${ballot.letters} ===`);
  const results = new Map<Prompt, Cast[]>();
  for (const prompt of PROMPTS) {
    const { casts, failures } = await castVotes(prompt, ballot);
    results.set(prompt, casts);
    if (failures) console.log(`  ${prompt}: ${failures} unusable votes`);
    const t = totals[prompt];
    for (const c of casts) {
      const rank = ballot.ranking.indexOf(c.text);
      t.votes++;
      if (rank === 0) t.first++;
      if (rank >= 0 && rank < 3) t.top3++;
      if (rank >= 0 && rank < 5) t.top5++;
    }
  }

  console.log(`\n  rank  ${PROMPTS.map((p) => p.padStart(4)).join(' ')}  answer`);
  const byRank = [...ballot.answers].sort((a, b) => rankOf(ballot, a.text) - rankOf(ballot, b.text));
  for (const a of byRank) {
    const rank = ballot.ranking.indexOf(a.text);
    const counts = PROMPTS.map((p) => String(results.get(p)!.filter((c) => c.text === a.text).length).padStart(4));
    console.log(`  ${(rank >= 0 ? `#${rank + 1}` : '-').padEnd(4)}  ${counts.join(' ')}  ${a.text}`);
  }

  const sample = results.get('new');
  if (sample?.length) {
    console.log('\n  New prompt comments (first round of votes):');
    for (const c of sample.slice(0, new Set(ballot.answers.map((a) => a.author)).size)) {
      console.log(`    ${c.persona.name.padEnd(20)} → ${c.text}\n      ${c.comment}`);
    }
  }
}

console.log(`\n=== All ballots: share of votes going to your picks (${REPS} reps) ===`);
console.log('prompt  votes  your #1  your top 3  your top 5');
for (const prompt of PROMPTS) {
  const t = totals[prompt];
  console.log(`${prompt.padEnd(6)}  ${String(t.votes).padStart(5)}  ${pct(t.first, t.votes).padStart(7)}  ${pct(t.top3, t.votes).padStart(10)}  ${pct(t.top5, t.votes).padStart(10)}`);
}

function rankOf(ballot: Ballot, text: string): number {
  const rank = ballot.ranking.indexOf(text);
  return rank < 0 ? 99 : rank;
}
