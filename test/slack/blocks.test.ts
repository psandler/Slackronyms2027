import { describe, expect, it } from 'vitest';
import { scoreRound } from '../../src/game/scoring.js';
import { answerModal, ballotMessage, escape, gameOverMessage, resultsMessage } from '../../src/slack/blocks.js';
import { ACTION } from '../../src/slack/ids.js';
import { buttonIds, contains } from '../helpers/fakeSlack.js';

describe('blocks', () => {
  it('escapes mrkdwn control characters in player text', () => {
    expect(escape('<@U123> & <!channel>')).toBe('&lt;@U123&gt; &amp; &lt;!channel&gt;');
    const ballot = ballotMessage({
      gameId: 'g',
      round: 1,
      letters: ['A', 'B'],
      ballot: [{ id: 'r1-1', text: 'Alert <!here> Bob' }],
      secondsLeft: 30,
      votedNames: [],
      closed: false,
    });
    expect(contains(ballot, '<!here>')).toBe(false);
    expect(buttonIds(ballot)).toEqual([ACTION.vote]);
  });

  it('breaks down points and flags non-voters in results', () => {
    const score = scoreRound({
      letterCount: 3,
      answers: [
        { authorId: 'A', text: 'Apes Bake Cakes', submittedAt: 1 },
        { authorId: 'B', text: 'Ants Build Castles', submittedAt: 2 },
        { authorId: 'C', text: 'All Bets Called', submittedAt: 3 },
      ],
      votes: new Map([
        ['B', 'A'],
        ['C', 'A'],
      ]),
      speedBonus: 2,
      votedForWinnerBonus: 1,
    });
    const names: Record<string, string> = { A: 'Alice', B: 'Bob', C: 'Cal' };
    const msg = resultsMessage(1, 3, ['A', 'B', 'C'], score, [], (id) => names[id] ?? id);
    // A won and was fastest, but didn't vote: still marked, scores nothing.
    expect(contains(msg, "🏆 ⚡ *Apes Bake Cakes*\\nAlice · 2 votes · 🚫 *0 pts* (didn't vote)")).toBe(true);
    expect(contains(msg, '+1 for voting for the winner: Bob, Cal')).toBe(true);
    expect(msg.text).toBe('Round 1 won by Alice');
  });

  it('announces co-winners on a tie', () => {
    const standings = [
      { id: 'A', name: 'Alice', isBot: false, score: 9 },
      { id: 'B', name: 'Bob', isBot: false, score: 9 },
      { id: 'C', name: 'Cal', isBot: false, score: 2 },
    ];
    const msg = gameOverMessage(standings, ['A', 'B']);
    expect(contains(msg, "tie between Alice and Bob with 9 points each")).toBe(true);
    expect(contains(msg, '🥇 Bob: *9*')).toBe(true); // ties share a rank
    expect(contains(msg, '🥉 Cal: *2*')).toBe(true);
  });

  it('builds the answer form with game and round in its metadata', () => {
    const view = answerModal({ gameId: 'g1', round: 2, letters: ['T', 'B', 'S', 'K'], currentAnswer: undefined, maxLength: 200, secondsLeft: 42 });
    expect(JSON.parse(view.private_metadata!)).toEqual({ gameId: 'g1', round: 2 });
    expect(JSON.stringify(view)).not.toContain('initial_value');
    expect(JSON.stringify(view)).toContain('*42s* left');
    expect(view.notify_on_close).toBe(true);
    // In the last 10 seconds, the countdown looks urgent.
    expect(JSON.stringify(answerModal({ gameId: 'g1', round: 2, letters: ['T'], currentAnswer: undefined, maxLength: 200, secondsLeft: 10 }))).toContain('⏰ *10s left!*');
    expect(JSON.stringify(answerModal({ gameId: 'g1', round: 2, letters: ['T'], currentAnswer: undefined, maxLength: 200, secondsLeft: 11 }))).toContain('⏳ *11s* left');
    expect(JSON.stringify(answerModal({ gameId: 'g1', round: 2, letters: ['T'], currentAnswer: undefined, maxLength: 200, secondsLeft: 0, closed: true }))).toContain('Answers are closed');
  });
});
