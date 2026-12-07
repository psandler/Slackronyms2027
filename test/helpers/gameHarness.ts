import { Game } from '../../src/game/game.js';
import type { EventOf, GameEvent, GameEventType } from '../../src/game/events.js';
import { seededRandom } from '../../src/game/random.js';
import { defaultSettings, type GameSettings } from '../../src/game/settings.js';
import { FakeScheduler } from './fakeScheduler.js';

export const HOST = 'U_HOST';

/** A Game wired to a fake clock, recording every event it emits. */
export function createHarness(settings: Partial<GameSettings> = {}, seed = 42) {
  const scheduler = new FakeScheduler();
  const random = seededRandom(seed);
  const game = new Game('C_GAME', HOST, {
    scheduler,
    random,
    settings: { ...defaultSettings, ...settings },
    id: 'game-1',
    onListenerError: (e) => {
      throw e;
    },
  });
  const events: GameEvent[] = [];
  game.subscribe((e) => events.push(e));

  const all = <T extends GameEventType>(type: T) => events.filter((e): e is EventOf<T> => e.type === type);
  const last = <T extends GameEventType>(type: T): EventOf<T> => {
    const found = all(type).at(-1);
    if (!found) throw new Error(`No ${type} event yet`);
    return found;
  };

  /** Seats the given human ids (host included only if listed) and starts. */
  const startWith = (ids: string[]) => {
    for (const id of ids) expectOk(game.join(id, `Name ${id}`));
    expectOk(game.start(HOST));
  };

  /** A valid answer for the current round's letters. */
  const validAnswer = (tag = '') => last('roundStarted').letters.map((l) => `${l}${tag}word`).join(' ');

  /** Ballot id of an answer that isn't this player's own. */
  const otherBallotId = (playerId: string, preferAuthorText?: string) => {
    const ballot = last('votingStarted').ballot;
    const own = game.ownBallotId(playerId);
    const choice = ballot.find((b) => b.id !== own && (!preferAuthorText || b.text === preferAuthorText)) ?? ballot.find((b) => b.id !== own);
    if (!choice) throw new Error(`No ballot choice for ${playerId}`);
    return choice.id;
  };

  return { game, scheduler, events, all, last, startWith, validAnswer, otherBallotId };
}

export function expectOk(result: { ok: boolean; error?: string }): void {
  if (!result.ok) throw new Error(`Expected ok, got error: ${result.error}`);
}
