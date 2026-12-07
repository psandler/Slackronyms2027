import { describe, expect, it } from 'vitest';
import { createHarness, expectOk, HOST } from '../helpers/gameHarness.js';

describe('Game lobby', () => {
  it('lets players join and announces the lobby', () => {
    const { game, last } = createHarness();
    expectOk(game.join('A', 'Alice'));
    expectOk(game.join('B', 'Bob'));
    expect(last('lobbyUpdated').players.map((p) => p.name)).toEqual(['Alice', 'Bob']);
  });

  it('rejects a duplicate join', () => {
    const { game } = createHarness();
    game.join('A', 'Alice');
    expect(game.join('A', 'Alice')).toEqual({ ok: false, error: "You're already in this game." });
  });

  it('caps the game at 8 players, bots included', () => {
    const { game } = createHarness();
    for (let i = 0; i < 6; i++) expectOk(game.join(`P${i}`, `P${i}`));
    expectOk(game.addBot(HOST));
    expectOk(game.addBot(HOST));
    expect(game.join('late', 'Late')).toEqual({ ok: false, error: 'The game is full (8 players).' });
    expect(game.addBot(HOST).ok).toBe(false);
  });

  it('only lets the host add bots, and gives them unique names', () => {
    const { game } = createHarness();
    expect(game.addBot('A')).toEqual({ ok: false, error: 'Only the host can add bots.' });
    expectOk(game.addBot(HOST));
    expectOk(game.addBot(HOST));
    const bots = game.getPlayers();
    expect(bots.every((b) => b.isBot)).toBe(true);
    expect(new Set(bots.map((b) => b.name)).size).toBe(2);
  });

  it('lets a player leave the lobby', () => {
    const { game } = createHarness();
    game.join('A', 'Alice');
    expectOk(game.leave('A'));
    expect(game.getPlayers()).toEqual([]);
    expect(game.leave('A').ok).toBe(false);
  });

  it('only starts for the host, with at least 3 players', () => {
    const { game } = createHarness();
    game.join('A', 'Alice');
    game.join('B', 'Bob');
    expect(game.start('A')).toEqual({ ok: false, error: 'Only the host can start the game.' });
    expect(game.start(HOST)).toEqual({ ok: false, error: 'You need at least 3 players to start (there are 2).' });
    game.addBot(HOST);
    expectOk(game.start(HOST)); // the host isn't seated, and that's fine
    expect(game.phase).toBe('answering');
  });

  it('closes the lobby once the game starts', () => {
    const { game, startWith } = createHarness();
    startWith(['A', 'B', 'C']);
    expect(game.join('D', 'Dee')).toEqual({ ok: false, error: 'The game has already started.' });
    expect(game.leave('A').ok).toBe(false);
    expect(game.addBot(HOST).ok).toBe(false);
  });
});

describe('Game rounds', () => {
  it('starts round 1 with 3 letters and a 60 second answer timer', () => {
    const { startWith, last } = createHarness();
    startWith(['A', 'B', 'C']);
    const round = last('roundStarted');
    expect(round).toMatchObject({ round: 1, totalRounds: 3, endsAt: 60_000 });
    expect(round.letters).toHaveLength(3);
  });

  it('validates answers, and lets players replace theirs', () => {
    const { game, startWith, validAnswer, last } = createHarness();
    startWith(['A', 'B', 'C']);
    expect(game.submitAnswer('A', 'nope').ok).toBe(false);
    expect(game.submitAnswer('outsider', validAnswer())).toEqual({ ok: false, error: "You're not in this game." });

    expectOk(game.submitAnswer('A', validAnswer('1')));
    expect(last('answerAccepted')).toMatchObject({ playerId: 'A', replaced: false, answeredIds: ['A'] });
    expectOk(game.submitAnswer('A', validAnswer('2')));
    expect(last('answerAccepted')).toMatchObject({ playerId: 'A', replaced: true, answeredIds: ['A'] });
  });

  it('rejects an answer someone else already wrote, ignoring case, punctuation and spacing', () => {
    const { game, startWith, validAnswer } = createHarness();
    startWith(['A', 'B', 'C']);
    expectOk(game.submitAnswer('A', validAnswer('x')));
    const copy = `  ${validAnswer('x').toUpperCase().replace(' ', ',   ')}!`;
    expect(game.submitAnswer('B', copy)).toEqual({ ok: false, error: 'Someone already wrote that one! Change at least one word.' });
    // Pieces without a letter aren't words, so adding a number doesn't make it different.
    const padded = validAnswer('x').replace(' ', ' 123 & ');
    expect(game.submitAnswer('B', padded)).toEqual({ ok: false, error: 'Someone already wrote that one! Change at least one word.' });
    expectOk(game.submitAnswer('B', validAnswer('y')));
    expectOk(game.submitAnswer('A', validAnswer('x'))); // resubmitting your own answer is fine
    expect(game.currentAnswer('B')).toBe(validAnswer('y'));
  });

  it('closes answering early once every player has answered', () => {
    const { game, startWith, validAnswer, last, scheduler } = createHarness();
    startWith(['A', 'B', 'C']);
    scheduler.advance(5_000);
    for (const id of ['A', 'B', 'C']) expectOk(game.submitAnswer(id, validAnswer(id)));
    expect(game.phase).toBe('voting');
    const voting = last('votingStarted');
    expect(voting.ballot).toHaveLength(3);
    expect(voting.endsAt).toBe(5_000 + 30_000);
    // Ballot lines carry no author information.
    expect(Object.keys(voting.ballot[0] ?? {}).sort()).toEqual(['id', 'text']);
  });

  it('closes answering when the timer runs out', () => {
    const { game, startWith, validAnswer, scheduler } = createHarness();
    startWith(['A', 'B', 'C']);
    game.submitAnswer('A', validAnswer());
    scheduler.advance(59_999);
    expect(game.phase).toBe('answering');
    scheduler.advance(1);
    expect(game.phase).toBe('voting');
    expect(game.submitAnswer('B', validAnswer()).ok).toBe(false);
  });

  it('skips a round nobody answered and moves on after the pause', () => {
    const { game, startWith, scheduler, last } = createHarness();
    startWith(['A', 'B', 'C']);
    scheduler.advance(60_000);
    expect(last('roundSkipped').round).toBe(1);
    expect(game.phase).toBe('intermission');
    scheduler.advance(10_000);
    expect(last('roundStarted').round).toBe(2);
  });

  it("rejects self-votes, accepts changed votes, and closes early when everyone's voted", () => {
    const { game, startWith, validAnswer, scheduler, last, otherBallotId } = createHarness();
    startWith(['A', 'B', 'C']);
    for (const id of ['A', 'B', 'C']) game.submitAnswer(id, validAnswer(id));

    const ownA = game.ownBallotId('A');
    expect(ownA).toBeDefined();
    expect(game.vote('A', ownA ?? '')).toEqual({ ok: false, error: "You can't vote for your own answer." });
    expect(game.vote('A', 'nonsense').ok).toBe(false);

    expectOk(game.vote('A', otherBallotId('A')));
    expectOk(game.vote('A', otherBallotId('A')));
    expect(last('voteAccepted')).toMatchObject({ voterId: 'A', changed: true });

    expectOk(game.vote('B', otherBallotId('B')));
    expect(game.phase).toBe('voting');
    scheduler.advance(1_000);
    expectOk(game.vote('C', otherBallotId('C')));
    expect(last('roundResults').round).toBe(1);
    expect(game.phase).toBe('intermission');
  });

  it('lets players who did not answer vote', () => {
    const { game, startWith, validAnswer, scheduler } = createHarness();
    startWith(['A', 'B', 'C']);
    game.submitAnswer('A', validAnswer());
    game.submitAnswer('B', validAnswer('b'));
    scheduler.advance(60_000);
    expectOk(game.vote('C', game.ownBallotId('A') ?? ''));
  });

  it('scores the round and keeps a running total', () => {
    const { game, startWith, validAnswer, last, scheduler } = createHarness();
    startWith(['A', 'B', 'C']);
    game.submitAnswer('A', validAnswer('a'));
    scheduler.advance(1_000);
    game.submitAnswer('B', validAnswer('b'));
    scheduler.advance(1_000);
    game.submitAnswer('C', validAnswer('c'));
    const aId = game.ownBallotId('A') ?? '';
    const bId = game.ownBallotId('B') ?? '';
    game.vote('A', bId);
    game.vote('B', aId);
    game.vote('C', aId);

    const results = last('roundResults');
    // A: 2 votes + 3 winner bonus + 2 speed (first answer with a vote) = 7.
    // B: 1 vote + 1 for voting for the winner = 2. C: 1 for voting for the winner.
    expect(Object.fromEntries(results.score.pointsByPlayer)).toEqual({ A: 7, B: 2, C: 1 });
    expect(results.standings.map((s) => [s.id, s.score])).toEqual([
      ['A', 7],
      ['B', 2],
      ['C', 1],
    ]);
  });

  it('plays 3 rounds of 3, 4 and 5 letters with growing answer times, then ends the game', () => {
    const { game, startWith, scheduler, all, last } = createHarness();
    startWith(['A', 'B', 'C']);
    scheduler.runAll(); // nobody plays: every phase runs out on its timer

    const rounds = all('roundStarted');
    expect(rounds.map((r) => r.letters.length)).toEqual([3, 4, 5]);
    // starts: 0; then +60s answer +10s pause; then +70s +10s
    expect(rounds.map((r) => r.endsAt)).toEqual([60_000, 70_000 + 70_000, 70_000 + 80_000 + 80_000]);
    expect(game.phase).toBe('finished');
    expect(last('gameOver').winnerIds.sort()).toEqual(['A', 'B', 'C']); // all tied at 0
    expect(scheduler.pending).toBe(0);
  });

  it('declares the top scorer the winner', () => {
    const h = createHarness();
    h.startWith(['A', 'B', 'C']);
    for (let round = 1; round <= 3; round++) {
      for (const id of ['A', 'B', 'C']) expectOk(h.game.submitAnswer(id, h.validAnswer(id)));
      const aId = h.game.ownBallotId('A') ?? '';
      h.game.vote('A', h.game.ownBallotId('B') ?? '');
      h.game.vote('B', aId);
      h.game.vote('C', aId);
      h.scheduler.advance(10_000);
    }
    const over = h.last('gameOver');
    expect(over.winnerIds).toEqual(['A']);
    expect(over.standings[0]?.id).toBe('A');
  });
});

describe('Stopping a game', () => {
  it('only the host can stop it, and nothing fires afterwards', () => {
    const { game, startWith, scheduler, validAnswer, last } = createHarness();
    startWith(['A', 'B', 'C']);
    expect(game.cancel('A')).toEqual({ ok: false, error: 'Only the host can stop the game.' });
    expectOk(game.cancel(HOST));
    expect(last('gameCancelled').byPlayerId).toBe(HOST);
    expect(game.phase).toBe('cancelled');
    expect(scheduler.pending).toBe(0);
    expect(game.submitAnswer('A', validAnswer()).ok).toBe(false);
    expect(game.cancel(HOST).ok).toBe(false);
  });

  it('can stop a lobby', () => {
    const { game } = createHarness();
    expectOk(game.cancel(HOST));
    expect(game.isActive).toBe(false);
  });
});
