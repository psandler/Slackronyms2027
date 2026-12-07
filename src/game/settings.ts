/** Every tunable game rule lives here. See REQUIREMENTS.md sections 3–6. */
export interface GameSettings {
  minPlayers: number;
  maxPlayers: number;
  /** Letters per round; its length is the number of rounds. */
  letterSequence: readonly number[];
  /** Letters that can be drawn. */
  letterPool: string;
  maxAnswerLength: number;

  answerBaseMs: number;
  /** Extra answering time for each letter beyond 3. */
  answerPerExtraLetterMs: number;
  voteMs: number;
  /** Pause between a round's results and the next round. */
  interRoundPauseMs: number;

  speedBonus: number;
  votedForWinnerBonus: number;

  /** Bots act at a random time within these windows (ms after the phase starts). */
  botAnswerDelayMs: readonly [min: number, max: number];
  botVoteDelayMs: readonly [min: number, max: number];
}

export const defaultSettings: GameSettings = {
  minPlayers: 3,
  maxPlayers: 8,
  letterSequence: [3, 4, 5],
  letterPool: 'ABCDEFGHIJKLMNOPRSTUVWY', // no Q, X, Z
  maxAnswerLength: 200,

  answerBaseMs: 60_000,
  answerPerExtraLetterMs: 10_000,
  voteMs: 30_000,
  interRoundPauseMs: 10_000,

  speedBonus: 2,
  votedForWinnerBonus: 1,

  botAnswerDelayMs: [10_000, 50_000],
  botVoteDelayMs: [2_000, 10_000],
};

export function answerTimeMs(settings: GameSettings, letterCount: number): number {
  return settings.answerBaseMs + Math.max(0, letterCount - 3) * settings.answerPerExtraLetterMs;
}
