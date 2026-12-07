import type { types } from '@slack/bolt';
import type { BallotEntry, PlayerView, Standing } from '../game/events.js';
import type { RoundScore } from '../game/scoring.js';
import { ACTION, ANSWER_BLOCK, ANSWER_INPUT, ANSWER_VIEW, encodeValue } from './ids.js';

/** Block Kit rendering. Pure functions: game data in, Slack message payloads out. */

export type Block = types.KnownBlock;
export type ModalView = types.ModalView;

export interface Rendered {
  /** Fallback text, used in notifications. */
  text: string;
  blocks: Block[];
}

/** From this many seconds left, the countdown looks urgent. */
export const HURRY_SECONDS = 10;

/** Escapes the characters Slack mrkdwn treats specially. */
export function escape(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const plain = (text: string) => ({ type: 'plain_text' as const, text, emoji: true });
const mrkdwn = (text: string) => ({ type: 'mrkdwn' as const, text });
const section = (text: string): Block => ({ type: 'section', text: mrkdwn(text) });
const context = (text: string): Block => ({ type: 'context', elements: [mrkdwn(text)] });
const header = (text: string): Block => ({ type: 'header', text: plain(text) });

/** Slack refuses a section whose text is longer than this. */
const SECTION_MAX = 3000;

/**
 * Lines of text in as few sections as fit: usually one. Long answers (escaping can make them
 * longer) spill into more, so Slack never refuses the message. Each line alone is well under the limit.
 */
function sections(lines: readonly string[], separator: string): Block[] {
  const texts: string[] = [];
  let current = '';
  for (const line of lines) {
    const next = current ? current + separator + line : line;
    if (next.length > SECTION_MAX && current) {
      texts.push(current);
      current = line;
    } else {
      current = next;
    }
  }
  if (current) texts.push(current);
  return texts.map(section);
}

const lettersText = (letters: readonly string[]) => letters.join('  ');
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const nameList = (names: readonly string[]) => (names.length ? names.map(escape).join(', ') : '_nobody yet_');

function countdown(secondsLeft: number, closedText: string, closed: boolean): string {
  if (closed) return closedText;
  const s = Math.max(0, secondsLeft);
  return s <= HURRY_SECONDS ? `⏰ *${s}s left!*` : `⏳ *${s}s* left`;
}

/** The line just above the buttons, saying what to do. */
const yourMove = (text: string): Block => context(`👉 *Your move:* ${text}`);

// ---- Lobby ----

export interface LobbyView {
  gameId: string;
  hostName: string;
  players: readonly PlayerView[];
  minPlayers: number;
  maxPlayers: number;
  state: 'open' | 'cancelled';
  /** Bots the host can still add. */
  availableBots: readonly { id: string; label: string }[];
}

/** The bot picker's value for "pick one for me". */
export const RANDOM_BOT = 'random';

export function lobbyMessage(view: LobbyView): Rendered {
  const { players, minPlayers, maxPlayers } = view;
  const seated = `*Players (${players.length}/${maxPlayers}):* ${nameList(players.map((p) => (p.isBot ? `${p.name} (bot)` : p.name)))}`;
  if (view.state !== 'open') {
    return { text: 'Slackronyms lobby cancelled.', blocks: [section('The host cancelled this game.')] };
  }

  const value = encodeValue(view.gameId);
  const need = minPlayers - players.length;
  return {
    text: `Slackronyms lobby is open, hosted by ${view.hostName}. Click Join to play.`,
    blocks: [
      section(`🎉 *A game is starting!* Click *Join* to play.
${seated}`),
      context(
        need > 0
          ? `Needs ${plural(need, 'more player')} to start. Only the host can add bots, start or cancel.`
          : 'Ready when the host is. Only the host can add bots, start or cancel.',
      ),
      {
        type: 'actions',
        elements: [
          { type: 'button', action_id: ACTION.join, text: plain('Join'), value, style: 'primary' },
          { type: 'button', action_id: ACTION.leave, text: plain('Leave'), value },
          ...(players.length < maxPlayers && view.availableBots.length > 0 ? [botPicker(view)] : []),
          { type: 'button', action_id: ACTION.start, text: plain('Start'), value },
          { type: 'button', action_id: ACTION.cancel, text: plain('Cancel'), value, style: 'danger' },
        ],
      },
    ],
  };
}

function botPicker(view: LobbyView) {
  const option = (text: string, id: string) => ({ text: plain(text), value: encodeValue(view.gameId, id) });
  return {
    type: 'static_select' as const,
    action_id: ACTION.addBot,
    placeholder: plain('Add a bot 🤖'),
    options: [option('🎲 Surprise me', RANDOM_BOT), ...view.availableBots.map((b) => option(b.label, b.id))],
  };
}

// ---- Answering ----

export interface RoundView {
  gameId: string;
  round: number;
  totalRounds: number;
  letters: readonly string[];
  secondsLeft: number;
  answeredNames: readonly string[];
  closed: boolean;
}

export function roundMessage(view: RoundView): Rendered {
  const blocks: Block[] = [
    section(`*Round ${view.round} of ${view.totalRounds}.* Write a phrase whose words start with these letters, in order:`),
    header(lettersText(view.letters)),
    section(countdown(view.secondsLeft, 'Answers are closed.', view.closed)),
    context(`*Answered:* ${nameList(view.answeredNames)}`),
  ];
  if (!view.closed) {
    blocks.push(yourMove('click *Submit answer* and write your phrase.'));
    blocks.push({
      type: 'actions',
      elements: [
        { type: 'button', action_id: ACTION.answer, text: plain('Submit answer ✍️'), value: encodeValue(view.gameId, undefined, view.round), style: 'primary' },
      ],
    });
  }
  return { text: `Round ${view.round}: ${view.letters.join(' ')}`, blocks };
}

// ---- Voting ----

export interface BallotView {
  gameId: string;
  round: number;
  letters: readonly string[];
  ballot: readonly BallotEntry[];
  secondsLeft: number;
  votedNames: readonly string[];
  closed: boolean;
}

export function ballotMessage(view: BallotView): Rendered {
  const blocks: Block[] = [
    section(
      `🗳️ *Round ${view.round} vote: ${view.letters.join(' ')}.* Pick your favorite. You can't vote for your own, and you can change your vote until time runs out.`,
    ),
    section(countdown(view.secondsLeft, 'Voting is closed.', view.closed)),
    context(`*Voted:* ${nameList(view.votedNames)}`),
  ];
  if (!view.closed) blocks.push(yourMove('click *Vote* next to your favorite.'));
  view.ballot.forEach((entry, i) => {
    const text = `*${i + 1}.* ${escape(entry.text)}`;
    blocks.push(
      view.closed
        ? { type: 'section', block_id: entry.id, text: mrkdwn(text) }
        : {
            type: 'section',
            block_id: entry.id,
            text: mrkdwn(text),
            accessory: {
              type: 'button',
              action_id: ACTION.vote,
              text: plain('Vote'),
              value: encodeValue(view.gameId, entry.id, view.round),
              style: 'primary',
              // Every button says "Vote"; screen readers hear which answer it's for.
              accessibility_label: truncate(`Vote for ${i + 1}: ${entry.text}`, 75),
            },
          },
    );
  });
  // The top-level text is what notifications and screen readers get, so it carries the answers too.
  const answers = view.ballot.map((entry, i) => `${i + 1}. ${escape(entry.text)}`);
  return { text: [`Round ${view.round} vote: ${view.letters.join(' ')}`, ...answers].join('\n'), blocks };
}

// ---- Results ----

const MEDALS = ['🥇', '🥈', '🥉'];

/** Standings on one plain line, for the accessible text of a message. */
function plainStandings(standings: readonly Standing[]): string {
  return standings.map((s) => `${escape(s.name)} ${s.score}`).join(', ');
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function standingsText(standings: readonly Standing[]): string {
  return standings
    .map((s) => {
      const rank = standings.findIndex((o) => o.score === s.score); // ties share a rank
      return `${MEDALS[rank] ?? `${rank + 1}.`} ${escape(s.name)}: *${s.score}*`;
    })
    .join('\n');
}

export function resultsMessage(
  round: number,
  totalRounds: number,
  letters: readonly string[],
  score: RoundScore,
  standings: readonly Standing[],
  nameOf: (id: string) => string,
  commentCount = 0,
): Rendered {
  const lines = score.answers.map((a) => {
    const marks = `${a.isWinner ? '🏆 ' : ''}${a.isFastest ? '⚡ ' : ''}`;
    const author = escape(nameOf(a.authorId));
    const votes = plural(a.votes, 'vote');
    if (a.penalized) return `${marks}*${escape(a.text)}*\n${author} · ${votes} · 🚫 *0 pts* (didn't vote)`;
    const parts = [`${a.votePoints} for votes`];
    if (a.winnerBonus) parts.push(`+${a.winnerBonus} winner`);
    if (a.speedBonus) parts.push(`+${a.speedBonus} speed`);
    return `${marks}*${escape(a.text)}*\n${author} · ${votes} · *${plural(a.points, 'pt')}* (${parts.join(', ')})`;
  });

  const blocks: Block[] = [header(`Round ${round} results: ${lettersText(letters)}`), ...sections(lines, '\n\n')];

  const voterBonusNames = [...score.voterBonuses.entries()].filter(([, pts]) => pts > 0).map(([id]) => nameOf(id));
  if (voterBonusNames.length) blocks.push(context(`+1 for voting for the winner: ${nameList(voterBonusNames)}`));
  if (score.winnerIds.length === 0) blocks.push(context('Nobody got a vote this round.'));
  if (commentCount > 0) blocks.push(context(`💬 ${plural(commentCount, 'bot')} explained ${commentCount === 1 ? 'its vote' : 'their votes'} in the thread.`));

  blocks.push({ type: 'divider' });
  blocks.push(section(`*Scores after round ${round} of ${totalRounds}*\n${standingsText(standings)}`));
  if (round < totalRounds) blocks.push(context('Next round starts in a few seconds…'));

  const winners = score.winnerIds.map(nameOf);
  // The headline comes first, for notifications; the rest is for screen readers.
  const text = [
    winners.length ? `Round ${round} won by ${winners.map(escape).join(' and ')}` : `Round ${round} results`,
    ...score.answers.map((a) => `${escape(a.text)}: ${escape(nameOf(a.authorId))}, ${plural(a.votes, 'vote')}, ${plural(a.points, 'pt')}`),
    `Scores after round ${round} of ${totalRounds}: ${plainStandings(standings)}`,
  ].join('\n');
  return { text, blocks };
}

export function skippedMessage(round: number, letters: readonly string[]): Rendered {
  return {
    text: `Round ${round} skipped`,
    blocks: [section(`😶 Nobody answered round ${round} (${letters.join(' ')}), so it's skipped.`)],
  };
}

export function gameOverMessage(standings: readonly Standing[], winnerIds: readonly string[]): Rendered {
  const winners = standings.filter((s) => winnerIds.includes(s.id));
  const top = winners[0]?.score ?? 0;
  const names = winners.map((w) => escape(w.name));
  const headline =
    names.length > 1
      ? `🏁 *Game over!* It's a tie between ${names.join(' and ')} with ${plural(top, 'point')} each!`
      : `🏁 *Game over!* ${names[0] ?? 'Nobody'} wins with ${plural(top, 'point')}! 🎉`;
  return {
    text: `Slackronyms game over. Winner: ${names.join(' and ')}\nFinal scores: ${plainStandings(standings)}`,
    blocks: [section(headline), section(`*Final scores*\n${standingsText(standings)}`), context('Type `/acro start` to play again.')],
  };
}

export function cancelledMessage(byName: string): Rendered {
  return { text: 'Slackronyms game stopped.', blocks: [section(`🛑 ${escape(byName)} stopped the game. No points were awarded.`)] };
}

// ---- The game message ----

/**
 * The permanent message a game starts with. It never moves, so its thread holds the record:
 * round results, bot comments and the final scores. The board is a separate message below it.
 * Once a round has been played, it also shows that round's answers and points.
 */
export function gameHeaderMessage(
  hostName: string,
  state: 'on' | 'over' | 'cancelled',
  lastRound?: { round: LastRound; nameOf: (id: string) => string },
): Rendered {
  const intro = `🔤 *Slackronyms*, hosted by ${escape(hostName)}.`;
  const rest =
    state === 'on'
      ? 'Round results and bot comments go in this thread. The game board stays at the bottom of the channel.'
      : state === 'over'
        ? 'Game over. The results are in this thread.'
        : 'This game was stopped.';
  const blocks = [section(`${intro} ${rest}`)];
  if (lastRound) blocks.push(...lastRoundBlocks(lastRound.round, lastRound.nameOf));
  return { text: `Slackronyms, hosted by ${hostName}`, blocks };
}

// ---- The board ----

/** The previous round, shown on the board while the next one is played. */
export interface LastRound {
  round: number;
  letters: readonly string[];
  score: RoundScore;
}

export interface BoardView {
  hostName: string;
  /** What's happening now: the lobby, a round, a vote, results or the end. */
  main: Rendered;
  /** Shown above the main part when set (not with results, which carry their own). */
  lastRound?: LastRound | undefined;
  standings?: readonly Standing[] | undefined;
  nameOf: (id: string) => string;
}

/**
 * The game board: the channel message that shows the game now, updated in place from lobby to
 * final scores. Reposted at the bottom when people chat, so nothing is ever posted in its thread.
 */
export function boardMessage(view: BoardView): Rendered {
  // What happened so far on top; what to do now at the bottom, where the eye lands.
  // (No colored attachment: Slack folds long ones behind "Show more", buttons included.)
  const blocks: Block[] = [context(`🔤 *Slackronyms* · hosted by ${escape(view.hostName)}`)];
  if (view.lastRound) blocks.push(...lastRoundBlocks(view.lastRound, view.nameOf));
  if (view.standings?.length) blocks.push(context(`*Scores:* ${scoreLine(view.standings)}`));
  blocks.push({ type: 'divider' }, ...view.main.blocks);
  return { text: view.main.text, blocks };
}

function lastRoundBlocks({ round, letters, score }: LastRound, nameOf: (id: string) => string): Block[] {
  const lines = score.answers.map((a) => {
    const mark = a.isWinner ? '🏆 ' : '';
    return `${mark}${escape(a.text)} · _${escape(nameOf(a.authorId))}_ · ${plural(a.points, 'pt')}`;
  });
  return sections([`*Last round (${round}: ${letters.join(' ')})*`, ...lines], '\n');
}

/** All standings on one line, for the bottom of the board. */
function scoreLine(standings: readonly Standing[]): string {
  return standings
    .map((s) => {
      const rank = standings.findIndex((o) => o.score === s.score);
      return `${MEDALS[rank] ?? `${rank + 1}.`} ${escape(s.name)} *${s.score}*`;
    })
    .join('  ·  ');
}

// ---- Answer form ----

export interface AnswerModalInput {
  gameId: string;
  round: number;
  letters: readonly string[];
  currentAnswer: string | undefined;
  maxLength: number;
  secondsLeft: number;
  /** Answering is over; the form stays open only until the player closes it. */
  closed?: boolean;
}

export function answerModal(input: AnswerModalInput): ModalView {
  const blocks: Block[] = [
    section(`*Round ${input.round} letters:* ${input.letters.join(' ')}`),
    context(countdown(input.secondsLeft, '🔒 Answers are closed.', input.closed ?? false)),
  ];
  if (input.currentAnswer) {
    blocks.push(context(`Your current answer: *${escape(input.currentAnswer)}*. Submitting again replaces it.`));
  }
  blocks.push({
    type: 'input',
    block_id: ANSWER_BLOCK,
    label: plain('Your phrase'),
    hint: plain('One word for each letter, in order.'),
    element: {
      type: 'plain_text_input',
      action_id: ANSWER_INPUT,
      max_length: input.maxLength,
      ...(input.currentAnswer ? { initial_value: input.currentAnswer } : {}),
    },
  });
  return {
    type: 'modal',
    callback_id: ANSWER_VIEW,
    private_metadata: JSON.stringify({ gameId: input.gameId, round: input.round }),
    title: plain('Slackronyms'),
    submit: plain('Submit'),
    close: plain('Cancel'),
    // So the app hears when the form is closed, and stops updating its countdown.
    notify_on_close: true,
    blocks,
  };
}

export const HELP_TEXT = [
  '*Slackronyms* is an acronym game.',
  '• `/acro start` opens a game in this channel. You are the host: you can add bots (each has its own comic persona), start or cancel.',
  '• `/acro stop` ends the game (host only).',
  'Each round shows a few letters. Submit a phrase whose words start with those letters, in order, then vote for your favorite (not your own).',
  'Points: +1 per vote, a bonus for the round winner, +2 for the fastest answer that got a vote, and +1 for voting for the winner. Answer but skip voting and your answer scores nothing.',
].join('\n');

// ---- Vote comments ----

/** A bot's vote comment, posted in the results thread. Names the bot in the text when Slack won't show it as the author. */
export function voteCommentText(answerText: string, comment: string, voterName: string | null): string {
  const who = voterName ? `*${escape(voterName)}* voted for` : 'Voted for';
  return `${who} *“${escape(answerText)}”*
${escape(comment)}`;
}
