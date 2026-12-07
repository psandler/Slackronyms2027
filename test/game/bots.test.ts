import { describe, expect, it } from 'vitest';
import { BotDriver } from '../../src/game/bots.js';
import { seededRandom } from '../../src/game/random.js';
import { createWordBank, defaultWordBank } from '../../src/game/wordBank.js';
import { checkAnswer } from '../../src/game/letters.js';
import { createHarness, expectOk, HOST } from '../helpers/gameHarness.js';

describe('word bank', () => {
  it('returns a capitalized word for the letter, falling back to the letter itself', () => {
    const bank = createWordBank(['apple', 'avocado', 'Banana']);
    const random = seededRandom(3);
    expect(['Apple', 'Avocado']).toContain(bank.wordFor('a', random));
    expect(bank.wordFor('B', random)).toBe('Banana');
    expect(bank.wordFor('K', random)).toBe('K');
  });

  it('can make a valid answer for every letter in the default pool', () => {
    const random = seededRandom(5);
    for (const letter of 'ABCDEFGHIJKLMNOPRSTUVWY') {
      expect(checkAnswer([letter], defaultWordBank.wordFor(letter, random), 200).ok).toBe(true);
    }
  });
});

describe('BotDriver', () => {
  it('plays an all-bot game to the end without anyone being penalized', () => {
    const h = createHarness({}, 11);
    new BotDriver(h.game, { scheduler: h.scheduler, random: seededRandom(12) });
    for (let i = 0; i < 8; i++) expectOk(h.game.addBot(HOST));
    expectOk(h.game.start(HOST));

    h.scheduler.runAll();

    expect(h.game.phase).toBe('finished');
    const results = h.all('roundResults');
    expect(results).toHaveLength(3);
    for (const r of results) {
      expect(r.score.answers).toHaveLength(8);
      expect(r.score.answers.some((a) => a.penalized)).toBe(false);
    }
    expect(h.last('gameOver').winnerIds.length).toBeGreaterThan(0);
  });

  it('answers and votes within the configured delay windows, so rounds close early', () => {
    const h = createHarness({ botAnswerDelayMs: [1_000, 2_000], botVoteDelayMs: [1_000, 2_000] });
    new BotDriver(h.game, { scheduler: h.scheduler, random: seededRandom(1) });
    h.game.join('A', 'Alice');
    h.game.addBot(HOST);
    h.game.addBot(HOST);
    h.game.start(HOST);

    expectOk(h.game.submitAnswer('A', h.validAnswer()));
    h.scheduler.advance(2_000);
    expect(h.game.phase).toBe('voting'); // bots answered, so answering closed early

    expectOk(h.game.vote('A', h.otherBallotId('A')));
    h.scheduler.advance(2_000);
    expect(h.game.phase).toBe('intermission'); // bots voted, so voting closed early
  });

  it('never votes for its own answer', () => {
    const h = createHarness({}, 99);
    new BotDriver(h.game, { scheduler: h.scheduler, random: seededRandom(100) });
    for (let i = 0; i < 5; i++) h.game.addBot(HOST);
    h.game.start(HOST);
    h.scheduler.runAll();
    // a self-vote would be rejected, leaving the bot without a vote and penalized
    for (const r of h.all('roundResults')) expect(r.score.answers.every((a) => !a.penalized)).toBe(true);
    expect(h.all('voteAccepted')).toHaveLength(15);
  });

  it('stops acting once the game is cancelled', () => {
    const h = createHarness();
    new BotDriver(h.game, { scheduler: h.scheduler, random: seededRandom(1) });
    for (let i = 0; i < 3; i++) h.game.addBot(HOST);
    h.game.start(HOST);
    h.game.cancel(HOST);
    expect(h.scheduler.pending).toBe(0);
  });
});
