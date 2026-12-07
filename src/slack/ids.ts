/** Action, view and block ids shared by the renderers and the handlers. */
export const ACTION = {
  join: 'acro_join',
  leave: 'acro_leave',
  addBot: 'acro_add_bot',
  start: 'acro_start',
  cancel: 'acro_cancel',
  answer: 'acro_answer',
  vote: 'acro_vote',
} as const;

export type ActionId = (typeof ACTION)[keyof typeof ACTION];

export const ACTION_IDS: readonly string[] = Object.values(ACTION);

export const ANSWER_VIEW = 'acro_answer_view';
export const ANSWER_BLOCK = 'answer';
export const ANSWER_INPUT = 'text';

/**
 * Button values carry the game id, then an optional argument (a bot or ballot id), then the round
 * for buttons that belong to one. Stale buttons are caught by game and round, never by message.
 */
export function encodeValue(gameId: string, arg?: string, round?: number): string {
  if (round !== undefined) return `${gameId}|${arg ?? ''}|${round}`;
  return arg === undefined ? gameId : `${gameId}|${arg}`;
}

export function decodeValue(value: string): { gameId: string; arg: string | undefined; round: number | undefined } {
  const [gameId = '', arg, round] = value.split('|');
  return { gameId, arg: arg || undefined, round: round ? Number(round) : undefined };
}
