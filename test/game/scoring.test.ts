import { describe, expect, it } from 'vitest';
import { scoreRound, type ScoringAnswer } from '../../src/game/scoring.js';

const answer = (authorId: string, submittedAt: number): ScoringAnswer => ({ authorId, text: `${authorId}'s answer`, submittedAt });

function score(letterCount: number, answers: ScoringAnswer[], votes: Record<string, string>) {
  return scoreRound({
    letterCount,
    answers,
    votes: new Map(Object.entries(votes)),
    speedBonus: 2,
    votedForWinnerBonus: 1,
  });
}

const resultFor = (s: ReturnType<typeof score>, id: string) => s.answers.find((a) => a.authorId === id);

describe('scoreRound', () => {
  it('matches the worked example in REQUIREMENTS.md', () => {
    // 4 letters. B was fastest with a vote; A was slower but won with 3 votes.
    const s = score(4, [answer('a', 30), answer('b', 10), answer('c', 5)], {
      a: 'b', // authors must vote too
      b: 'a',
      c: 'a',
      v1: 'a',
    });

    expect(resultFor(s, 'a')).toMatchObject({ votes: 3, votePoints: 3, winnerBonus: 4, speedBonus: 0, points: 7 });
    expect(resultFor(s, 'b')).toMatchObject({ votes: 1, votePoints: 1, winnerBonus: 0, speedBonus: 2, points: 3 });
    expect(resultFor(s, 'c')).toMatchObject({ votes: 0, points: 0, isFastest: false });
    expect(s.winnerIds).toEqual(['a']);
    // b, c and v1 voted for the winner
    expect(Object.fromEntries(s.voterBonuses)).toEqual({ b: 1, c: 1, v1: 1 });
    expect(Object.fromEntries(s.pointsByPlayer)).toEqual({ a: 7, b: 4, c: 1, v1: 1 });
  });

  it('orders results by points, then votes', () => {
    const s = score(3, [answer('a', 30), answer('b', 10), answer('c', 5)], { a: 'b', b: 'a', c: 'a' });
    expect(s.answers.map((a) => a.authorId)).toEqual(['a', 'b', 'c']);
  });

  it('gives every tied winner the full winner bonus', () => {
    const s = score(5, [answer('a', 1), answer('b', 2), answer('c', 3)], { a: 'b', b: 'a', c: 'a', d: 'b' });
    expect(s.winnerIds.sort()).toEqual(['a', 'b']);
    expect(resultFor(s, 'a')?.winnerBonus).toBe(5);
    expect(resultFor(s, 'b')?.winnerBonus).toBe(5);
  });

  it('has no winner and no speed bonus when nobody gets a vote', () => {
    const s = score(3, [answer('a', 1), answer('b', 2)], {});
    expect(s.winnerIds).toEqual([]);
    expect(s.answers.every((a) => a.points === 0 && !a.isFastest)).toBe(true);
  });

  it('gives the speed bonus to the earliest answer that got a vote, not the earliest overall', () => {
    const s = score(3, [answer('early', 1), answer('mid', 5), answer('late', 9)], {
      early: 'late',
      mid: 'late',
      late: 'mid',
    });
    expect(resultFor(s, 'early')?.speedBonus).toBe(0);
    expect(resultFor(s, 'mid')?.speedBonus).toBe(2);
  });

  it('zeroes a non-voting author and forfeits their bonuses rather than passing them on', () => {
    // a wins and was fastest but didn't vote
    const s = score(3, [answer('a', 1), answer('b', 2), answer('c', 3)], { b: 'a', c: 'a', d: 'b' });
    const a = resultFor(s, 'a');
    expect(a).toMatchObject({ votes: 2, isWinner: true, isFastest: true, penalized: true, points: 0 });
    expect(resultFor(s, 'b')).toMatchObject({ votes: 1, winnerBonus: 0, speedBonus: 0, points: 1 });
    // voters for the (penalized) winner still get their bonus
    expect(Object.fromEntries(s.voterBonuses)).toEqual({ b: 1, c: 1 });
  });

  it("doesn't penalize the author of the only answer, who had nobody to vote for", () => {
    const s = score(3, [answer('a', 1)], { b: 'a', c: 'a' });
    expect(resultFor(s, 'a')).toMatchObject({ penalized: false, votePoints: 2, winnerBonus: 3, speedBonus: 2, points: 7 });
  });

  it('ignores self-votes defensively', () => {
    const s = score(3, [answer('a', 1), answer('b', 2)], { a: 'a', b: 'a' });
    expect(resultFor(s, 'a')?.votes).toBe(1);
  });
});
