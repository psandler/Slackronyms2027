// words.json is the EFF large wordlist: https://www.eff.org/deeplinks/2016/07/new-wordlists-random-passphrases
import words from './data/words.json' with { type: 'json' };
import { pick, type Random } from './random.js';

export interface WordBank {
  /** A random word starting with the letter (capitalized). */
  wordFor(letter: string, random: Random): string;
}

export function createWordBank(source: readonly string[]): WordBank {
  const byLetter = new Map<string, string[]>();
  for (const word of source) {
    const first = word.normalize('NFD')[0]?.toUpperCase();
    if (!first) continue;
    byLetter.set(first, [...(byLetter.get(first) ?? []), word]);
  }
  return {
    wordFor(letter, random) {
      const options = byLetter.get(letter.toUpperCase());
      // Fallback still passes validation: the bare letter is a one-letter word.
      const word = options ? pick(random, options) : letter;
      return word.charAt(0).toUpperCase() + word.slice(1);
    },
  };
}

export const defaultWordBank: WordBank = createWordBank(words);
