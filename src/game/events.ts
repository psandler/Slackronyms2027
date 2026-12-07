import type { RoundScore } from './scoring.js';

export interface PlayerView {
  id: string;
  name: string;
  isBot: boolean;
  /** Bots only: the persona the bot plays (see personas.ts). */
  personaId?: string;
}

/** A comment a player left with their vote, shown with the results. Bots explain their picks. */
export interface VoteComment {
  voterId: string;
  /** Author of the answer the comment is about. */
  authorId: string;
  text: string;
}

export interface Standing extends PlayerView {
  score: number;
}

/** A ballot line as players see it: no author. */
export interface BallotEntry {
  id: string;
  text: string;
}

/** What the engine tells the outside world (the Slack layer, bots). */
export type GameEvent =
  | { type: 'lobbyUpdated'; players: PlayerView[] }
  | { type: 'gameStarted'; players: PlayerView[]; totalRounds: number }
  | { type: 'roundStarted'; round: number; totalRounds: number; letters: string[]; endsAt: number }
  | { type: 'answerAccepted'; round: number; playerId: string; replaced: boolean; answeredIds: string[] }
  | { type: 'roundSkipped'; round: number; letters: string[] }
  | { type: 'votingStarted'; round: number; letters: string[]; ballot: BallotEntry[]; endsAt: number }
  | { type: 'voteAccepted'; round: number; voterId: string; changed: boolean; votedIds: string[] }
  | { type: 'roundResults'; round: number; totalRounds: number; letters: string[]; score: RoundScore; standings: Standing[]; comments: VoteComment[] }
  | { type: 'gameOver'; standings: Standing[]; winnerIds: string[] }
  | { type: 'gameCancelled'; byPlayerId: string };

export type GameEventType = GameEvent['type'];
export type EventOf<T extends GameEventType> = Extract<GameEvent, { type: T }>;
