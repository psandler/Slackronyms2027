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

/** Button values carry the game id, plus a ballot id for votes, so stale buttons are caught. */
export function encodeValue(gameId: string, arg?: string): string {
  return arg === undefined ? gameId : `${gameId}|${arg}`;
}

export function decodeValue(value: string): { gameId: string; arg: string | undefined } {
  const bar = value.indexOf('|');
  return bar === -1 ? { gameId: value, arg: undefined } : { gameId: value.slice(0, bar), arg: value.slice(bar + 1) };
}
