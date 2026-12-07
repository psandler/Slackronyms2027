import { describe, expect, it } from 'vitest';
import { BotDriver, WordListBrain, type AnswerRequest, type BotBrain, type VoteRequest } from '../../src/game/bots.js';
import { seededRandom } from '../../src/game/random.js';
import { createHarness, expectOk, HOST } from '../helpers/gameHarness.js';

/** Lets pending promise callbacks run. */
const flush = () => new Promise((resolve) => setImmediate(resolve));

/** A brain whose replies the test resolves by hand. */
function manualBrain() {
  const answers: { request: AnswerRequest; resolve: (text: string) => void; reject: (e: Error) => void }[] = [];
  const votes: { request: VoteRequest; resolve: (d: { ballotId: string; comment?: string }) => void }[] = [];
  const brain: BotBrain = {
    answer: (request) => new Promise((resolve, reject) => answers.push({ request, resolve, reject })),
    vote: (request) => new Promise((resolve) => votes.push({ request, resolve })),
  };
  return { brain, answers, votes };
}

function setup(brain: BotBrain, errors: unknown[] = []) {
  const h = createHarness({ botAnswerDelayMs: [3_000, 3_000], botVoteDelayMs: [2_000, 2_000] });
  new BotDriver(h.game, { scheduler: h.scheduler, random: seededRandom(5), brain, thinkTimeoutMs: 10_000, onBrainError: (e) => errors.push(e) });
  return h;
}

describe('BotDriver with a slow brain', () => {
  it('passes each bot its persona, and answers at its moment once the brain is ready', async () => {
    const m = manualBrain();
    const h = setup(m.brain);
    expectOk(h.game.addBot(HOST, 'granny'));
    h.game.join('A', 'Alice');
    h.game.join('B', 'Bob');
    expectOk(h.game.start(HOST));
    expect(m.answers.map((a) => a.request.persona?.id)).toEqual(['granny']);

    h.scheduler.advance(3_000); // the bot's moment comes, but it's still thinking
    expect(h.all('answerAccepted')).toHaveLength(0);
    m.answers[0]!.resolve(h.validAnswer('llm'));
    await flush();
    expect(h.all('answerAccepted').map((e) => e.playerId)).toEqual(['bot-1']);
  });

  it('waits for its moment when the brain is quick', async () => {
    const m = manualBrain();
    const h = setup(m.brain);
    h.game.addBot(HOST);
    h.game.join('A', 'Alice');
    h.game.join('B', 'Bob');
    h.game.start(HOST);
    m.answers[0]!.resolve(h.validAnswer('llm'));
    await flush();
    expect(h.all('answerAccepted')).toHaveLength(0);
    h.scheduler.advance(3_000);
    expect(h.all('answerAccepted')).toHaveLength(1);
  });

  it('falls back to the word list when the brain fails, stalls or gives an unusable answer', async () => {
    const m = manualBrain();
    const errors: unknown[] = [];
    const h = setup(m.brain, errors);
    for (let i = 0; i < 3; i++) h.game.addBot(HOST);
    h.game.join('A', 'Alice');
    h.game.start(HOST);

    m.answers[0]!.reject(new Error('server down'));
    m.answers[1]!.resolve('this does not fit the letters at all, sorry');
    // the third never answers
    await flush();
    h.scheduler.advance(3_000);
    expect(h.all('answerAccepted').map((e) => e.playerId)).toEqual(['bot-1', 'bot-2']);
    h.scheduler.advance(7_000); // the think timeout
    expect(h.all('answerAccepted').map((e) => e.playerId)).toEqual(['bot-1', 'bot-2', 'bot-3']);
    // The failure and the stall are both reported; the stalled request is told to stop.
    expect(errors.map((e) => (e as Error).message)).toEqual(['server down', 'No reply within 10s']);
    expect(m.answers[2]!.request.signal?.aborted).toBe(true);
    expect(m.answers[0]!.request.signal?.aborted).toBe(false); // the others finished on their own
  });

  it('tells a brain still thinking when the phase ends, and reports nothing for it', async () => {
    const m = manualBrain();
    const errors: unknown[] = [];
    const h = setup(m.brain, errors);
    h.game.addBot(HOST);
    h.game.join('A', 'Alice');
    h.game.join('B', 'Bob');
    h.game.start(HOST);
    const signal = m.answers[0]!.request.signal!;
    h.game.cancel(HOST);
    expect(signal.aborted).toBe(true);
    m.answers[0]!.reject(new Error('aborted'));
    await flush();
    expect(errors).toEqual([]);
  });

  it('ignores a reply that arrives after its phase is over', async () => {
    const m = manualBrain();
    const h = setup(m.brain);
    for (let i = 0; i < 3; i++) h.game.addBot(HOST);
    h.game.start(HOST);
    h.scheduler.advance(10_000); // the think timeout: the fallback answers for all three, so voting starts
    expect(h.game.phase).toBe('voting');
    expect(h.all('answerAccepted')).toHaveLength(3);
    m.answers[0]!.resolve(h.validAnswer('late'));
    await flush();
    expect(h.all('answerAccepted')).toHaveLength(3);
  });

  it('votes with the brain, passing the ballot without the bot’s own answer, and keeps the comment', async () => {
    const m = manualBrain();
    const h = setup(m.brain);
    h.game.addBot(HOST, 'sports');
    h.game.join('A', 'Alice');
    h.game.join('B', 'Bob');
    h.game.start(HOST);
    m.answers[0]!.resolve(h.validAnswer('bot'));
    await flush();
    h.scheduler.advance(3_000);
    h.game.submitAnswer('A', h.validAnswer('a'));
    h.game.submitAnswer('B', h.validAnswer('b'));
    expect(h.game.phase).toBe('voting');

    const request = m.votes[0]!.request;
    expect(request.ballot.map((b) => b.id)).not.toContain(h.game.ownBallotId('bot-1'));
    m.votes[0]!.resolve({ ballotId: request.ballot[0]!.id, comment: 'WHAT A PLAY!' });
    await flush();
    h.scheduler.advance(2_000);
    h.game.vote('A', h.game.ownBallotId('B')!);
    h.game.vote('B', h.game.ownBallotId('A')!);
    expect(h.last('roundResults').comments).toEqual([
      { voterId: 'bot-1', authorId: expect.any(String), text: 'WHAT A PLAY!' },
    ]);
  });

  it('uses its next answer when a player already wrote its favorite, then the word list', () => {
    const answerOf = (letters: readonly string[], tag: string) => letters.map((l) => `${l}${tag}word`).join(' ');
    const h = setup({
      // bot-1 has a spare; bot-2 only has the taken answer.
      answer: ({ botId, letters }) =>
        botId === 'bot-1' ? [answerOf(letters, 'taken'), answerOf(letters, 'spare')] : [answerOf(letters, 'taken')],
      vote: ({ ballot }) => ({ ballotId: ballot[0]!.id }),
    });
    h.game.addBot(HOST);
    h.game.addBot(HOST);
    h.game.join('A', 'Alice');
    h.game.start(HOST);
    expectOk(h.game.submitAnswer('A', h.validAnswer('taken'))); // Alice gets there first

    h.scheduler.advance(3_000);
    expect(h.game.phase).toBe('voting'); // both bots got an answer in
    const texts = h.last('votingStarted').ballot.map((b) => b.text);
    expect(texts).toHaveLength(3);
    expect(texts).toContain(h.validAnswer('spare'));
    expect(new Set(texts).size).toBe(3); // bot-2 fell back to the word list
  });

  it('waits for its moment while a human is still writing, and acts at once when every human is done', () => {
    const h = createHarness({ botAnswerDelayMs: [40_000, 40_000], botVoteDelayMs: [20_000, 20_000] });
    new BotDriver(h.game, { scheduler: h.scheduler, random: seededRandom(5) });
    h.game.addBot(HOST);
    h.game.join('A', 'Alice');
    h.game.join('B', 'Bob');
    h.game.start(HOST);

    expectOk(h.game.submitAnswer('A', h.validAnswer('a')));
    h.scheduler.advance(1_000);
    expect(h.all('answerAccepted').map((e) => e.playerId)).toEqual(['A']); // Bob is still writing

    expectOk(h.game.submitAnswer('B', h.validAnswer('b')));
    h.scheduler.advance(0);
    expect(h.game.phase).toBe('voting'); // the bot answered at once

    h.game.vote('A', h.otherBallotId('A'));
    h.game.vote('B', h.otherBallotId('B'));
    h.scheduler.advance(0);
    expect(h.game.phase).toBe('intermission'); // and voted at once
  });

  it('keeps the word-list brain synchronous', () => {
    const h = createHarness({}, 11);
    new BotDriver(h.game, { scheduler: h.scheduler, random: seededRandom(12), brain: new WordListBrain(seededRandom(1)) });
    for (let i = 0; i < 3; i++) h.game.addBot(HOST);
    h.game.start(HOST);
    h.scheduler.runAll();
    expect(h.game.phase).toBe('finished');
  });
});
