import { describe, expect, it } from 'vitest';
import { PERSONAS } from '../../src/game/personas.js';
import { createHarness, expectOk, HOST } from '../helpers/gameHarness.js';

describe('bot personas', () => {
  it('seats a chosen persona under its emoji and name', () => {
    const { game } = createHarness();
    expectOk(game.addBot(HOST, 'foodie'));
    expect(game.getPlayers()).toEqual([{ id: 'bot-1', name: '🍝 Chef Gusto', isBot: true, personaId: 'foodie', score: 0 }]);
  });

  it('seats each persona at most once, and rejects unknown ones', () => {
    const { game } = createHarness();
    expectOk(game.addBot(HOST, 'granny'));
    expect(game.addBot(HOST, 'granny')).toEqual({ ok: false, error: 'Granny Byte is already playing.' });
    expect(game.addBot(HOST, 'nobody')).toEqual({ ok: false, error: "There's no bot by that name." });
    expect(game.availablePersonas().map((p) => p.id)).not.toContain('granny');
  });

  it('picks a random unseated persona when none is chosen, so 8 bots are all different', () => {
    const { game } = createHarness();
    for (let i = 0; i < 8; i++) expectOk(game.addBot(HOST));
    const ids = game.getPlayers().map((p) => p.personaId);
    expect(new Set(ids)).toEqual(new Set(PERSONAS.map((p) => p.id)));
    expect(game.availablePersonas()).toEqual([]);
  });

  it('falls back to plain bot names once every persona is seated', () => {
    const { game } = createHarness({ maxPlayers: 10 });
    for (let i = 0; i < 9; i++) expectOk(game.addBot(HOST));
    const last = game.getPlayers().at(-1)!;
    expect(last.personaId).toBeUndefined();
    expect(last.name).toMatch(/^🤖 /);
  });
});

describe('vote comments', () => {
  it('reports comments with the results, attached to the answer voted for', () => {
    const h = createHarness();
    h.startWith(['A', 'B', 'C']);
    for (const id of ['A', 'B', 'C']) expectOk(h.game.submitAnswer(id, h.validAnswer(id)));
    const ballotA = h.game.ownBallotId('A')!;
    expectOk(h.game.vote('B', ballotA, '  Made me laugh. '));
    expectOk(h.game.vote('C', ballotA));
    expectOk(h.game.vote('A', h.game.ownBallotId('B')!, 'Solid.'));
    expect(h.last('roundResults').comments).toEqual([
      { voterId: 'B', authorId: 'A', text: 'Made me laugh.' },
      { voterId: 'A', authorId: 'B', text: 'Solid.' },
    ]);
  });

  it('drops a comment when the vote is changed without one', () => {
    const h = createHarness();
    h.startWith(['A', 'B', 'C']);
    for (const id of ['A', 'B', 'C']) expectOk(h.game.submitAnswer(id, h.validAnswer(id)));
    expectOk(h.game.vote('B', h.game.ownBallotId('A')!, 'First thought'));
    expectOk(h.game.vote('B', h.game.ownBallotId('C')!));
    expectOk(h.game.vote('A', h.game.ownBallotId('B')!));
    expectOk(h.game.vote('C', h.game.ownBallotId('A')!));
    expect(h.last('roundResults').comments).toEqual([]);
  });
});
