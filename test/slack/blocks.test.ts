import { describe, expect, it } from 'vitest';
import { scoreRound } from '../../src/game/scoring.js';
import { answerModal, ballotMessage, boardMessage, escape, gameOverMessage, resultsMessage } from '../../src/slack/blocks.js';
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
    // Escaped wherever Slack reads mrkdwn. The button's accessibility label is plain text,
    // which Slack never turns into a mention, so it keeps the answer as written.
    const withoutLabels = JSON.stringify(ballot.blocks).replace(/"accessibility_label":"[^"]*"/g, '');
    expect(withoutLabels).not.toContain('<!here>');
    expect(ballot.text).not.toContain('<!here>');
    expect(JSON.stringify(ballot.blocks)).toContain('"accessibility_label":"Vote for 1: Alert <!here> Bob"');
    expect(ballot.text).toBe('Round 1 vote: A B\n1. Alert &lt;!here&gt; Bob');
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
    // The accessible text: the headline first, then every answer and the scores.
    expect(msg.text.split('\n')).toEqual([
      'Round 1 won by Alice',
      'Apes Bake Cakes: Alice, 2 votes, 0 pts',
      'Ants Build Castles: Bob, 0 votes, 0 pts',
      'All Bets Called: Cal, 0 votes, 0 pts',
      'Scores after round 1 of 3: ',
    ]);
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

  it("splits long results across sections, so Slack's 3,000-character limit is never hit", () => {
    // Eight 200-character answers of ampersands: each escapes to 1,000 characters.
    const ids = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
    const score = scoreRound({
      letterCount: 1,
      answers: ids.map((id, i) => ({ authorId: id, text: `A${'&'.repeat(199)}`, submittedAt: i })),
      votes: new Map([['B', 'A']]),
      speedBonus: 2,
      votedForWinnerBonus: 1,
    });
    const sectionTexts = (blocks: readonly { type: string }[]) =>
      blocks.filter((b) => b.type === 'section').map((b) => (b as unknown as { text: { text: string } }).text.text);
    const results = resultsMessage(1, 3, ['A'], score, [], (id) => id);
    const board = boardMessage({ hostName: 'Host', main: { text: '', blocks: [] }, lastRound: { round: 1, letters: ['A'], score }, nameOf: (id) => id });
    for (const message of [results, board]) {
      const texts = sectionTexts(message.blocks);
      expect(Math.max(...texts.map((t) => t.length))).toBeLessThanOrEqual(3000);
      expect(texts.join('')).toContain('&amp;'.repeat(199));
    }
    expect(sectionTexts(results.blocks).length).toBeGreaterThan(2);
  });
});
