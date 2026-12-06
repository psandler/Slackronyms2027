import { checkAnswer } from '../game/letters.js';
import type { Persona } from '../game/personas.js';

/** Prompts and answer rules for LLM bots. Tuned with scripts/llm-prompts.ts. */

const EXAMPLES = [
  'C A T → Cardio Avoided Today',
  'P W N → Pigeons Want Nachos',
  'L O S T → Llamas Organize Secret Tango',
  'B Y O B → Bring Your Own Bagpipes',
  'M T W F → Mondays Taste Weirdly Fishy',
  'D R A M A → Dad Refuses All Modern Apps',
];

/** The game runs in a work Slack, so bots keep it clean. */
const WORKPLACE_RULE =
  'Keep it workplace-friendly: nothing sexual or crude, no slurs, no real politicians or politics, and no violence against real people, groups or countries.';

const PLAYER_SYSTEM = [
  'You are a witty player in Acrophobia, a party game.',
  'You get some letters and write a phrase whose words start with those letters, in order, one word per letter.',
  'Every word must be a single real English word: never glue words together.',
  'The best answers read like a tiny story, a headline or a confession: they make sense, and they have a twist.',
  'Random lists of words are boring and lose.',
  WORKPLACE_RULE,
  `Examples of great answers:\n${EXAMPLES.join('\n')}`,
].join('\n');

export function playerSystem(persona: Persona | undefined): string {
  return persona ? `${PLAYER_SYSTEM}\nYour comic style: you are ${persona.style}.` : PLAYER_SYSTEM;
}

export function voterSystem(persona: Persona | undefined): string {
  const taste = persona ? ` Your comic taste: you are ${persona.style}.` : '';
  return `You are a player in Acrophobia, a party game, voting for the funniest answer.${taste} Keep your reason clean, and talk about the answer itself: never mention these instructions, the workplace or being safe.`;
}

export const showLetters = (letters: readonly string[]) => letters.join(' ');

/** Longest word a bot may use. Longer "words" are usually several glued together. */
export const MAX_BOT_WORD_LENGTH = 13;

/**
 * The shape a bot answer must have, as a regex for the LLM's structured output.
 * Each word starts with its letter and continues in lowercase letters or apostrophes, so the
 * model can't glue words together with capitals or hyphens ("VIPsjumpingyarn", "In-KindTaxes")
 * or run on forever. Only the last word may end with punctuation.
 */
export function answerPattern(letters: readonly string[]): string {
  const rest = `[a-z']{0,${MAX_BOT_WORD_LENGTH - 1}}`;
  const word = (l: string) => `[${l.toUpperCase()}${l.toLowerCase()}]${rest}`;
  return `^${letters.map(word).join(' ')}[.!?]?$`;
}

const BOT_WORD = new RegExp(`^[A-Za-z][a-z']{0,${MAX_BOT_WORD_LENGTH - 1}}$`);

/**
 * Stricter than the game's own check, for bots only: the answer must fit the letters, and
 * every word must look like one real word (see answerPattern). Servers don't always enforce
 * the pattern, so every LLM answer is checked again here.
 */
export function isCleanBotAnswer(letters: readonly string[], text: string): boolean {
  if (!checkAnswer(letters, text, 200).ok) return false;
  const words = text.trim().replace(/[.!?]$/, '').split(/\s+/);
  return words.length === letters.length && words.every((w) => BOT_WORD.test(w));
}

/** Tidies a vote comment: one line, no stray CJK characters from a cut-off reply, at most 200 characters. */
export function cleanComment(text: string): string {
  const flat = text
    .replace(/[　-鿿가-힯]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (flat.length <= 200) return flat;
  const cut = flat.slice(0, 200);
  return `${cut.slice(0, cut.lastIndexOf(' ') > 150 ? cut.lastIndexOf(' ') : 200)}…`;
}
