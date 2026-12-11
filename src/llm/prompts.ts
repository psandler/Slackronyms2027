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

/**
 * What makes a good answer. Bots write to it, pick their best draft by it, and vote by it,
 * so the answers and the votes chase the same thing.
 */
const GOOD_ANSWER = [
  'What makes a great answer, most important first:',
  '1. It is a complete phrase that makes sense: a headline, a tiny story, an excuse or a confession. Convoluted sense is fine; no sense is not.',
  '2. It does not trail off: an answer ending on a dangling word like "our", "over", "yet" or "the" is unfinished, and loses.',
  '3. It has a twist or a surprise that makes people smile.',
  '4. The words fit naturally, with no filler forced in just to match a letter.',
  'Random strings of words lose, however wacky they are.',
].join('\n');

const PLAYER_SYSTEM = [
  'You are a witty player in Acrophobia, a party game.',
  'You get some letters and write a phrase whose words start with those letters, in order, one word per letter.',
  'Every word must be a single real English word: never glue words together.',
  GOOD_ANSWER,
  WORKPLACE_RULE,
  `Examples of great answers:\n${EXAMPLES.join('\n')}`,
].join('\n');

export function playerSystem(persona: Persona | undefined): string {
  return persona ? `${PLAYER_SYSTEM}\nYour comic style: you are ${persona.style}.` : PLAYER_SYSTEM;
}

/**
 * Bots vote as fair judges by GOOD_ANSWER, whatever their persona; the persona only gives
 * the comment its voice. (Voting by persona taste made the pun lover pick puns, and so on.)
 */
export function voterSystem(persona: Persona | undefined): string {
  const voice = persona ? `you are ${persona.style}` : 'you are a friendly player';
  return [
    'You judge a round of Acrophobia, a party game: each player got the same letters and wrote a phrase whose words start with those letters, in order.',
    GOOD_ANSWER,
    'Vote for the answer most players would agree is best by these rules, not the one that suits your own taste.',
    `Then comment on your pick in character: ${voice}. Talk about the answer itself, and keep it clean.`,
  ].join('\n');
}

/** The voting request: a short judgement first, so the choice is reasoned, then the pick and the comment. */
export function voteRequest(letters: readonly string[], numberedAnswers: string): string {
  return [
    `Letters: ${showLetters(letters)}`,
    `Answers:\n${numberedAnswers}`,
    'In "thoughts", note in a few words which answers are complete and make sense, and which of those is best.',
    'In "choice", give the number of the best answer.',
    'In "comment", give your in-character comment on it: one sentence of at most 20 words.',
    'Reply as JSON.',
  ].join('\n');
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
