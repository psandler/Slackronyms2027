import { describe, expect, it } from 'vitest';
import { Game } from '../../src/game/game.js';
import { GameManager } from '../../src/game/manager.js';
import { seededRandom } from '../../src/game/random.js';
import { FakeScheduler } from '../helpers/fakeScheduler.js';

function createManager() {
  const scheduler = new FakeScheduler();
  return new GameManager((channelId, hostId) => new Game(channelId, hostId, { scheduler, random: seededRandom(1) }));
}

describe('GameManager', () => {
  it('allows only one active game in the whole workspace', () => {
    const manager = createManager();
    const first = manager.openLobby('C1', 'U1');
    expect(first.ok).toBe(true);
    expect(manager.openLobby('C2', 'U2')).toEqual({
      ok: false,
      error: 'A game is already running.',
      activeChannelId: 'C1',
    });
  });

  it('allows a new game once the current one is stopped', () => {
    const manager = createManager();
    const first = manager.openLobby('C1', 'U1');
    if (!first.ok) throw new Error('expected a game');
    first.game.cancel('U1');
    expect(manager.current).toBeNull();
    expect(manager.openLobby('C2', 'U2').ok).toBe(true);
  });
});
