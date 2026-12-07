import { pick, type Random } from './random.js';

export function generateLetters(count: number, pool: string, random: Random): string[] {
  const letters = [...pool.toUpperCase()];
  return Array.from({ length: count }, () => pick(random, letters));
}

export type AnswerCheck = { ok: true; text: string } | { ok: false; error: string };

/**
 * Checks an answer against the round's letters (REQUIREMENTS.md 4.2).
 * Words are whitespace-separated tokens that contain at least one letter, so
 * stray symbols like "&" or "-" are ignored. A word's first letter is matched
 * case-insensitively, ignoring leading punctuation and accents.
 */
export function checkAnswer(letters: readonly string[], raw: string, maxLength: number): AnswerCheck {
  const text = raw.trim().replace(/\s+/g, ' ');
  if (text === '') return { ok: false, error: 'Your answer is empty.' };
  if (text.length > maxLength) return { ok: false, error: `Keep it to ${maxLength} characters or fewer.` };

  const words = text.split(' ').filter((token) => /\p{L}/u.test(token));
  if (words.length !== letters.length) {
    return {
      ok: false,
      error: `You need ${letters.length} words (${letters.join(' ')}), but your answer has ${words.length}.`,
    };
  }

  for (const [i, word] of words.entries()) {
    const expected = letters[i]?.toUpperCase();
    if (firstLetter(word) !== expected) {
      return { ok: false, error: `Word ${i + 1} ("${word}") should start with ${expected}.` };
    }
  }

  return { ok: true, text: capitalizeWords(text) };
}

/**
 * Capitalizes the first letter of every word and leaves the rest as typed, so
 * "nasa rocks" becomes "Nasa Rocks" but "NASA" and "McDonald's" stay as they are.
 */
export function capitalizeWords(text: string): string {
  return text
    .split(' ')
    .map((token) => token.replace(/\p{L}/u, (letter) => letter.toUpperCase()))
    .join(' ');
}

function firstLetter(word: string): string | undefined {
  return word.normalize('NFD').match(/\p{L}/u)?.[0]?.toUpperCase();
}
