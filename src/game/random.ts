/** Source of randomness, injected so tests can be deterministic. */
export interface Random {
  /** A float in [0, 1). */
  next(): number;
}

export const mathRandom: Random = { next: () => Math.random() };

/** Small deterministic PRNG (mulberry32) for tests and reproducible games. */
export function seededRandom(seed: number): Random {
  let state = seed >>> 0;
  return {
    next() {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
  };
}

/** Integer in [0, maxExclusive). */
export function randomInt(random: Random, maxExclusive: number): number {
  return Math.floor(random.next() * maxExclusive);
}

/** Integer in [min, max], inclusive. */
export function randomBetween(random: Random, min: number, max: number): number {
  return min + randomInt(random, max - min + 1);
}

export function pick<T>(random: Random, items: readonly T[]): T {
  if (items.length === 0) throw new Error('pick() from an empty list');
  return items[randomInt(random, items.length)] as T;
}

export function shuffle<T>(random: Random, items: readonly T[]): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = randomInt(random, i + 1);
    [result[i], result[j]] = [result[j] as T, result[i] as T];
  }
  return result;
}
