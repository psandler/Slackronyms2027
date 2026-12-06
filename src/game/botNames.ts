export const BOT_NAMES = [
  'Botsy McBotface',
  'Acro-Bot',
  'Sir Types-a-Lot',
  'Lexi Con',
  'Ada Byte',
  'Captain Initials',
  'Robo Wordsworth',
  'Gizmo',
] as const;

/** The nth bot's display name (0-based), unique even past the list's end. */
export function botName(index: number): string {
  const base = BOT_NAMES[index % BOT_NAMES.length];
  const cycle = Math.floor(index / BOT_NAMES.length);
  return `🤖 ${base}${cycle > 0 ? ` ${cycle + 1}` : ''}`;
}
