import type { Game } from './game.js';

export type OpenLobbyResult = { ok: true; game: Game } | { ok: false; error: string; activeChannelId: string };

/** Enforces "one game at a time, workspace-wide" (REQUIREMENTS.md section 3). */
export class GameManager {
  private game: Game | null = null;

  constructor(private readonly createGame: (channelId: string, hostId: string) => Game) {}

  get current(): Game | null {
    return this.game?.isActive ? this.game : null;
  }

  openLobby(channelId: string, hostId: string): OpenLobbyResult {
    const active = this.current;
    if (active) return { ok: false, error: 'A game is already running.', activeChannelId: active.channelId };

    const game = this.createGame(channelId, hostId);
    this.game = game;
    return { ok: true, game };
  }
}
