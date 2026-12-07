/** Round scoring, as a pure function. See REQUIREMENTS.md section 6. */

export interface ScoringAnswer {
  authorId: string;
  text: string;
  submittedAt: number;
}

export interface ScoringInput {
  letterCount: number;
  answers: readonly ScoringAnswer[];
  /** voterId -> authorId of the answer they voted for. */
  votes: ReadonlyMap<string, string>;
  speedBonus: number;
  votedForWinnerBonus: number;
}

export interface AnswerResult {
  authorId: string;
  text: string;
  votes: number;
  isWinner: boolean;
  isFastest: boolean;
  /** The author could have voted but didn't, so this answer scores nothing. */
  penalized: boolean;
  votePoints: number;
  winnerBonus: number;
  speedBonus: number;
  points: number;
}

export interface RoundScore {
  /** Sorted by points, then votes, both descending. */
  answers: AnswerResult[];
  winnerIds: string[];
  /** Voter-for-winner bonus by player. */
  voterBonuses: ReadonlyMap<string, number>;
  /** Every point earned this round, by player. */
  pointsByPlayer: ReadonlyMap<string, number>;
}

export function scoreRound(input: ScoringInput): RoundScore {
  const { answers, letterCount } = input;

  const voteCounts = new Map<string, number>(answers.map((a) => [a.authorId, 0]));
  for (const [voterId, authorId] of input.votes) {
    if (voterId === authorId || !voteCounts.has(authorId)) continue; // defensive: self-votes don't count
    voteCounts.set(authorId, (voteCounts.get(authorId) ?? 0) + 1);
  }
  const votesFor = (authorId: string) => voteCounts.get(authorId) ?? 0;

  const maxVotes = Math.max(0, ...voteCounts.values());
  const winnerIds = maxVotes > 0 ? answers.filter((a) => votesFor(a.authorId) === maxVotes).map((a) => a.authorId) : [];

  const voted = answers.filter((a) => votesFor(a.authorId) > 0);
  const fastestTime = Math.min(...voted.map((a) => a.submittedAt));
  const fastestIds = new Set(voted.filter((a) => a.submittedAt === fastestTime).map((a) => a.authorId));

  const results: AnswerResult[] = answers.map((a) => {
    const couldVote = answers.some((other) => other.authorId !== a.authorId);
    const penalized = couldVote && !input.votes.has(a.authorId);
    const isWinner = winnerIds.includes(a.authorId);
    const isFastest = fastestIds.has(a.authorId);
    const votePoints = penalized ? 0 : votesFor(a.authorId);
    const winnerBonus = isWinner && !penalized ? letterCount : 0;
    const speedBonus = isFastest && !penalized ? input.speedBonus : 0;
    return {
      authorId: a.authorId,
      text: a.text,
      votes: votesFor(a.authorId),
      isWinner,
      isFastest,
      penalized,
      votePoints,
      winnerBonus,
      speedBonus,
      points: votePoints + winnerBonus + speedBonus,
    };
  });
  results.sort((x, y) => y.points - x.points || y.votes - x.votes);

  const voterBonuses = new Map<string, number>();
  for (const [voterId, authorId] of input.votes) {
    if (voterId !== authorId && winnerIds.includes(authorId)) voterBonuses.set(voterId, input.votedForWinnerBonus);
  }

  const pointsByPlayer = new Map<string, number>();
  const add = (id: string, points: number) => pointsByPlayer.set(id, (pointsByPlayer.get(id) ?? 0) + points);
  for (const r of results) add(r.authorId, r.points);
  for (const [id, bonus] of voterBonuses) add(id, bonus);

  return { answers: results, winnerIds, voterBonuses, pointsByPlayer };
}
