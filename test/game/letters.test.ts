import { describe, expect, it } from 'vitest';
import { checkAnswer, generateLetters } from '../../src/game/letters.js';
import { seededRandom } from '../../src/game/random.js';
import { defaultSettings } from '../../src/game/settings.js';

describe('generateLetters', () => {
  it('draws the requested number of letters from the pool', () => {
    const letters = generateLetters(5, 'AB', seededRandom(1));
    expect(letters).toHaveLength(5);
    for (const l of letters) expect(['A', 'B']).toContain(l);
  });

  it('never draws Q, X or Z from the default pool', () => {
    const letters = generateLetters(2000, defaultSettings.letterPool, seededRandom(7));
    expect(letters.some((l) => ['Q', 'X', 'Z'].includes(l))).toBe(false);
  });
});

describe('checkAnswer', () => {
  const TBS = ['T', 'B', 'S'];
  const check = (text: string, letters = TBS) => checkAnswer(letters, text, 200);

  it('accepts a matching answer, case-insensitively, and capitalizes every word', () => {
    expect(check('tacos Before sunrise')).toEqual({ ok: true, text: 'Tacos Before Sunrise' });
  });

  it('capitalizes only the first letter of each word, after any leading punctuation', () => {
    expect(check('"tacos" (before) éclairs...', ['T', 'B', 'E'])).toEqual({ ok: true, text: '"Tacos" (Before) Éclairs...' });
    expect(check("TACOS bigMac mcDonald's", ['T', 'B', 'M'])).toEqual({ ok: true, text: "TACOS BigMac McDonald's" });
    expect(check('tacos & beans - salsa')).toEqual({ ok: true, text: 'Tacos & Beans - Salsa' });
  });

  it('trims and collapses whitespace', () => {
    expect(check('  Tacos   Before\tSunrise ')).toEqual({ ok: true, text: 'Tacos Before Sunrise' });
  });

  it('ignores leading punctuation and accents', () => {
    expect(check('"Tacos" (before) Ésunrise...', ['T', 'B', 'E']).ok).toBe(true);
  });

  it('ignores tokens with no letters, like & or -', () => {
    expect(check('Tacos & Beans - Salsa').ok).toBe(true);
  });

  it('rejects the wrong number of words', () => {
    expect(check('Tacos Before')).toEqual({
      ok: false,
      error: 'You need 3 words (T B S), but your answer has 2.',
    });
  });

  it('names the first word that has the wrong letter', () => {
    expect(check('Tacos After Sunrise')).toEqual({ ok: false, error: 'Word 2 ("After") should start with B.' });
  });

  it('rejects empty and over-long answers', () => {
    expect(check('   ').ok).toBe(false);
    expect(checkAnswer(TBS, `T B S${'x'.repeat(200)}`, 200)).toEqual({
      ok: false,
      error: 'Keep it to 200 characters or fewer.',
    });
  });
});
