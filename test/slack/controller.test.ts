import { describe, expect, it, vi } from 'vitest';
import { BotDriver, WordListBrain, type BotBrain } from '../../src/game/bots.js';
import { Game } from '../../src/game/game.js';
import { GameManager } from '../../src/game/manager.js';
import { seededRandom } from '../../src/game/random.js';
import { SlackController, type ChannelMessageInput } from '../../src/slack/controller.js';
import { ACTION, ANSWER_VIEW, encodeValue } from '../../src/slack/ids.js';
import { FakeScheduler } from '../helpers/fakeScheduler.js';
import { buttonIds, contains, createFakeSlack } from '../helpers/fakeSlack.js';



const HOST = 'U_HOST';
const CHANNEL = 'C_GAME';

function setup(brain?: BotBrain) {
  const slack = createFakeSlack();
  const scheduler = new FakeScheduler();
  const errors: unknown[][] = [];
  let gameCount = 0;
  const manager = new GameManager((channelId, hostId) => {
    const game = new Game(channelId, hostId, {
      scheduler,
      random: seededRandom(7),
      id: `game-${++gameCount}`,
      onListenerError: (e) => {
        throw e;
      },
    });
    new BotDriver(game, { scheduler, random: seededRandom(8), ...(brain ? { brain } : {}) });
    return game;
  });
  const controller = new SlackController({
    api: slack.api,
    manager,
    scheduler,
    logger: { error: (...args: unknown[]) => errors.push(args) },
  });

  const start = (userId = HOST, channelId = CHANNEL) => controller.command({ userId, userName: userId, channelId, text: 'start' });
  const click = (actionId: string, userId: string, arg?: string) =>
    controller.action({
      actionId,
      userId,
      userName: userId,
      value: encodeValue(manager.current?.id ?? 'none', arg, actionId === ACTION.answer || actionId === ACTION.vote ? manager.current?.roundNumber : undefined),
      triggerId: 'trigger',
    });
  const settle = async () => {
    await controller.messages?.idle();
  };
  const game = () => {
    const g = manager.current;
    if (!g) throw new Error('no game');
    return g;
  };
  const answerMeta = () => JSON.stringify({ gameId: game().id, round: game().roundNumber });
  const validAnswer = () => game().currentLetters().map((l) => `${l}ish`).join(' ');

  /** The board as it is now; its ts changes when it's reposted. */
  const board = () => slack.current(controller.messages?.boardTs ?? 'none');
  /** A person posts in the game channel. */
  const chat = (extra: Partial<ChannelMessageInput> = {}) =>
    controller.channelMessage({ channelId: CHANNEL, userId: 'U_CHATTY', ts: `chat${scheduler.now()}`, ...extra });

  return { slack, scheduler, manager, controller, errors, start, click, settle, game, answerMeta, validAnswer, board, chat };
}

describe('SlackController: commands', () => {
  it('shows help for /acro with no subcommand', async () => {
    const t = setup();
    expect(await t.controller.command({ userId: HOST, userName: 'h', channelId: CHANNEL, text: '' })).toContain('/acro start');
  });

  it('opens a lobby with buttons, named after the host', async () => {
    const t = setup();
    expect(await t.start()).toBeNull();
    await t.settle();
    expect(t.slack.posted).toHaveLength(2); // the game message, then the board
    expect(contains(t.slack.posted[0]!, 'Round results and bot comments go in this thread')).toBe(true);
    expect(contains(t.slack.posted[0]!, 'Last round')).toBe(false); // nothing played yet
    const lobby = t.slack.posted[1]!;
    expect(lobby.channel).toBe(CHANNEL);
    expect(contains(lobby, 'hosted by Display U_HOST')).toBe(true);
    expect(buttonIds(lobby)).toEqual([ACTION.join, ACTION.leave, ACTION.addBot, ACTION.start, ACTION.cancel]);
  });

  it('refuses a second game anywhere in the workspace', async () => {
    const t = setup();
    await t.start();
    expect(await t.start('U_OTHER', 'C_OTHER')).toBe(`A game is already running in <#${CHANNEL}>.`);
  });

  it('gives up cleanly when it cannot post in the channel', async () => {
    const t = setup();
    t.slack.api.chat.postMessage.mockRejectedValueOnce(new Error('not_in_channel'));
    expect(await t.start()).toContain('/invite @Slackronyms');
    expect(t.manager.current).toBeNull();
    expect(t.errors).toHaveLength(1);
  });

  it('lets only the host stop the game, and marks the lobby cancelled', async () => {
    const t = setup();
    await t.start();
    expect(await t.controller.command({ userId: 'U_X', userName: 'x', channelId: CHANNEL, text: 'stop' })).toBe(
      'Only the host can stop the game.',
    );
    expect(await t.controller.command({ userId: HOST, userName: 'h', channelId: CHANNEL, text: 'STOP' })).toBeNull();
    await t.settle();
    const lobby = t.board();
    expect(contains(lobby, 'The host cancelled this game.')).toBe(true);
    expect(buttonIds(lobby)).toEqual([]);
    expect(t.manager.current).toBeNull();
  });
});

describe('SlackController: lobby buttons', () => {
  it('updates the lobby message as players join and bots are added', async () => {
    const t = setup();
    await t.start();
    expect(await t.click(ACTION.join, 'U_ALICE')).toBeNull();
    expect(await t.click(ACTION.addBot, HOST)).toBeNull();
    await t.settle();
    const lobby = t.board();
    expect(contains(lobby, 'Players (2/8):* Display U_ALICE, ')).toBe(true);
    expect(contains(lobby, ' (bot)')).toBe(true);
  });

  it('offers a bot picker with every persona not yet seated, and adds the one picked', async () => {
    const t = setup();
    await t.start();
    await t.settle();
    const options = () => JSON.stringify(t.board().blocks);
    expect(options()).toContain('🎲 Surprise me');
    expect(options()).toContain('🍝 Chef Gusto: food critic');

    expect(await t.click(ACTION.addBot, HOST, 'foodie')).toBeNull();
    await t.settle();
    expect(contains(t.board(), 'Players (1/8):* 🍝 Chef Gusto (bot)')).toBe(true);
    expect(options()).not.toContain('Chef Gusto: food critic');
    expect(await t.click(ACTION.addBot, HOST, 'foodie')).toBe('Chef Gusto is already playing.');
    expect(await t.click(ACTION.addBot, HOST, 'random')).toBeNull();
    expect(t.game().getPlayers().filter((p) => p.isBot)).toHaveLength(2);
  });

  it('hides the bot picker once the game is full', async () => {
    const t = setup();
    await t.start();
    for (let i = 0; i < 8; i++) await t.click(ACTION.addBot, HOST);
    await t.settle();
    expect(buttonIds(t.board())).toEqual([ACTION.join, ACTION.leave, ACTION.start, ACTION.cancel]);
  });

  it('replies privately with the engine error', async () => {
    const t = setup();
    await t.start();
    await t.click(ACTION.join, 'U_ALICE');
    expect(await t.click(ACTION.join, 'U_ALICE')).toBe("You're already in this game.");
    expect(await t.click(ACTION.addBot, 'U_ALICE')).toBe('Only the host can add bots.');
    expect(await t.click(ACTION.start, HOST)).toBe('You need at least 3 players to start (there are 1).');
  });

  it('rejects buttons from a game that has ended', async () => {
    const t = setup();
    await t.start();
    const stale = encodeValue(t.game().id);
    await t.click(ACTION.cancel, HOST);
    expect(await t.controller.action({ actionId: ACTION.join, userId: 'U_A', userName: 'a', value: stale, triggerId: 'x' })).toBe(
      'That game is over.',
    );
  });
});

describe('SlackController: playing a game', () => {
  async function startedGame() {
    const t = setup();
    await t.start();
    await t.click(ACTION.join, HOST);
    await t.click(ACTION.addBot, HOST);
    await t.click(ACTION.addBot, HOST);
    expect(await t.click(ACTION.start, HOST)).toBeNull();
    await t.settle();
    return t;
  }

  /** The board: the one channel message the whole game is shown in. */
  const board = (t: ReturnType<typeof setup>) => t.board();

  it('turns the lobby board into the round, with a Submit button and the scores', async () => {
    const t = await startedGame();
    expect(t.slack.posted.filter((p) => !p.thread_ts)).toHaveLength(2); // nothing new in the channel: the game message and the board
    expect(buttonIds(board(t))).toEqual([ACTION.answer]);
    expect(contains(board(t), 'Round 1 of 3')).toBe(true);
    expect(contains(board(t), t.game().currentLetters().join('  '))).toBe(true);
    expect(contains(board(t), '60s')).toBe(true);
    expect(contains(board(t), '*Scores:*')).toBe(true);
    expect(board(t).blocks.at(-1)?.type).toBe('actions'); // what to do now is always last
  });

  it('keeps the last round above the current action, and the vote buttons last', async () => {
    const t = await startedGame();
    t.controller.submitAnswer({ userId: HOST, privateMetadata: t.answerMeta(), text: t.validAnswer() });
    t.scheduler.advance(0); // the host has answered, so the bots answer at once, which closes answering
    await t.settle();
    const votingBlocks = board(t).blocks;
    expect(JSON.stringify(votingBlocks.at(-1))).toContain(ACTION.vote);
    expect(JSON.stringify(votingBlocks.at(0))).not.toContain(ACTION.vote);

    t.scheduler.advance(40_000); // voting times out (the host doesn't vote), results show, round 2 starts
    await t.settle();
    const text = JSON.stringify(board(t).blocks);
    expect(text.indexOf('Last round (1:')).toBeLessThan(text.indexOf('Round 2 of 3'));
    expect(board(t).blocks.at(-1)?.type).toBe('actions');
  });

  it('refreshes the countdown every 10 seconds', async () => {
    const t = await startedGame();
    // Keep the bots from closing the round early: answer for nobody, just watch the clock.
    t.scheduler.advance(2_000);
    await t.settle();
    t.scheduler.advance(8_000);
    await t.settle();
    expect(contains(board(t), '50s')).toBe(true);
  });

  it('opens the answer form, prefilled with the current answer on a second visit', async () => {
    const t = await startedGame();
    expect(await t.click(ACTION.answer, HOST)).toBeNull();
    const first = t.slack.views.at(-1)!;
    expect(first.callback_id).toBe(ANSWER_VIEW);
    expect(JSON.parse(first.private_metadata!)).toEqual({ gameId: t.game().id, round: 1 });

    expect(t.controller.submitAnswer({ userId: HOST, privateMetadata: t.answerMeta(), text: t.validAnswer() })).toBeNull();
    await t.click(ACTION.answer, HOST);
    expect(JSON.stringify(t.slack.views.at(-1))).toContain(`"initial_value":"${t.validAnswer()}"`);
  });

  it('keeps the countdown on an open answer form up to date, and marks it closed when answering ends', async () => {
    const t = await startedGame();
    await t.click(ACTION.answer, HOST);
    expect(contains(t.slack.views[0]!, '*60s* left')).toBe(true);
    const updatesOf = (id: string) => t.slack.viewUpdates.filter((u) => u.view_id === id);

    t.scheduler.advance(10_000);
    await t.settle();
    expect(contains(updatesOf('V1').at(-1)!.view, '*50s* left')).toBe(true);

    // The player closes it; Slack refuses the next update, and the app stops trying.
    t.slack.closedViews.add('V1');
    t.scheduler.advance(10_000);
    await t.settle();
    await t.click(ACTION.answer, HOST); // V2
    t.scheduler.advance(10_000);
    await t.settle();
    expect(updatesOf('V1')).toHaveLength(1);
    expect(contains(updatesOf('V2').at(-1)!.view, '*30s* left')).toBe(true);

    t.scheduler.advance(30_000); // time's up
    await t.settle();
    expect(contains(updatesOf('V2').at(-1)!.view, 'Answers are closed')).toBe(true);
  });

  it('stops updating an answer form once its answer is submitted, or when told it was closed', async () => {
    const t = await startedGame();
    await t.click(ACTION.answer, HOST); // V1
    await t.click(ACTION.answer, HOST); // V2
    expect(t.controller.submitAnswer({ userId: HOST, viewId: 'V1', privateMetadata: t.answerMeta(), text: t.validAnswer() })).toBeNull();
    t.controller.answerFormClosed('V2');
    t.scheduler.advance(10_000);
    await t.settle();
    expect(t.slack.viewUpdates).toHaveLength(0);
  });

  it("won't open the answer form for someone who isn't playing", async () => {
    const t = await startedGame();
    expect(await t.click(ACTION.answer, 'U_WATCHER')).toContain("You're not in this game");
    expect(t.slack.views).toHaveLength(0);
  });

  it('shows answer errors on the form and the answered list on the round message', async () => {
    const t = await startedGame();
    expect(t.controller.submitAnswer({ userId: HOST, privateMetadata: t.answerMeta(), text: 'nope' })).toMatch(/^You need 3 words/);
    expect(t.controller.submitAnswer({ userId: HOST, privateMetadata: t.answerMeta(), text: t.validAnswer() })).toBeNull();
    await t.settle();
    expect(contains(board(t), 'Answered:* Display U_HOST')).toBe(true);
  });

  it('refuses an answer from a form left open after the round closed', async () => {
    const t = await startedGame();
    const meta = t.answerMeta();
    t.scheduler.advance(60_000); // answering ends (bots answered), voting starts
    expect(t.controller.submitAnswer({ userId: HOST, privateMetadata: meta, text: t.validAnswer() })).toBe('That round has closed.');
  });

  it('runs voting on the board, then shows the results there and in its thread', async () => {
    const t = await startedGame();
    t.controller.submitAnswer({ userId: HOST, privateMetadata: t.answerMeta(), text: t.validAnswer() });
    t.scheduler.advance(0); // the host has answered, so the bots answer at once, which closes answering
    await t.settle();

    expect(contains(board(t), 'Round 1 vote')).toBe(true);
    expect(buttonIds(board(t))).toEqual([ACTION.vote, ACTION.vote, ACTION.vote]);

    const own = t.game().ownBallotId(HOST)!;
    expect(await t.click(ACTION.vote, HOST, own)).toBe("You can't vote for your own answer.");
    const other = ['r1-1', 'r1-2', 'r1-3'].find((id) => id !== own)!;
    expect(await t.click(ACTION.vote, HOST, other)).toBeNull(); // no private message: it would sit below the board

    t.scheduler.advance(0); // the host has voted, so the bots vote at once, which closes voting
    await t.settle();
    // The results are on the board for the pause between rounds, and stay in its thread.
    expect(contains(board(t), 'Scores after round 1 of 3')).toBe(true);
    expect(buttonIds(board(t))).toEqual([]);
    const results = t.slack.find('Round 1 results');
    expect(results.thread_ts).toBe('ts1');
    expect(contains(results, 'Display U_HOST')).toBe(true);
    // The game message, which never moves, shows the latest round too.
    expect(contains(t.slack.current('ts1'), 'Last round (1:')).toBe(true);

    // During the next round, the board still shows how the last one went.
    t.scheduler.advance(10_000);
    await t.settle();
    expect(contains(board(t), 'Round 2 of 3')).toBe(true);
    expect(contains(board(t), 'Last round (1:')).toBe(true);
    expect(t.slack.posted.filter((p) => !p.thread_ts)).toHaveLength(2);
  });

  it('plays to the end and announces the winner', async () => {
    const t = await startedGame();
    // The host never answers or votes; the bots carry the game.
    t.scheduler.runAll();
    await t.settle();
    expect(t.manager.current).toBeNull();
    expect(contains(board(t), 'Game over!')).toBe(true);
    expect(contains(board(t), 'Final scores')).toBe(true);
    const over = t.slack.posted.at(-1)!;
    expect(over.thread_ts).toBe('ts1');
    expect(over).not.toHaveProperty('reply_broadcast'); // the board already shows it in the channel
    expect(contains(over, 'Game over!')).toBe(true);
    expect(t.slack.posted.filter((p) => contains(p, 'results:'))).toHaveLength(3);
    expect(t.errors).toEqual([]);
  });

  /** Word-list bots that leave a comment with every vote. */
  const commenting = (): BotBrain => {
    const words = new WordListBrain(seededRandom(3));
    return { answer: (r) => words.answer(r), vote: (r) => ({ ...words.vote(r), comment: `${r.persona?.name ?? 'Bot'} approves!` }) };
  };

  async function personaRound(t: ReturnType<typeof setup>) {
    await t.start();
    for (const persona of ['granny', 'sports', 'drama']) await t.click(ACTION.addBot, HOST, persona);
    await t.click(ACTION.start, HOST);
    t.scheduler.advance(0); // with no humans to wait for, bots answer and vote at once
    await t.settle();
  }

  it('posts bot vote comments in the results thread, as the persona', async () => {
    const t = setup(commenting());
    await personaRound(t);
    const results = t.slack.find('Round 1 results');
    expect(contains(results, '3 bots explained their votes in the thread.')).toBe(true);
    const replies = t.slack.posted.filter((p) => p.thread_ts === 'ts1' && p !== results);
    expect(replies).toHaveLength(3);
    const granny = replies.find((r) => r.username === 'Granny Byte')!;
    expect(granny.icon_emoji).toBe(':yarn:');
    expect(granny.text).toMatch(/^Voted for \*“.+”\*\nGranny Byte approves!$/);
  });

  it('falls back to plain comments when Slack refuses a custom name', async () => {
    const t = setup(commenting());
    const post = t.slack.api.chat.postMessage.getMockImplementation()!;
    t.slack.api.chat.postMessage.mockImplementation(async (args) => {
      if (args.username) throw Object.assign(new Error('missing_scope'), { data: { error: 'missing_scope' } });
      return post(args);
    });
    await personaRound(t);
    const replies = t.slack.posted.filter((p) => p.thread_ts !== undefined && !contains(p, 'results:'));
    expect(replies).toHaveLength(3);
    expect(replies.some((r) => /^\*🧶 Granny Byte\* voted for \*“/.test(r.text))).toBe(true);
    expect(t.slack.api.chat.postMessage.mock.calls.filter(([a]) => a.username)).toHaveLength(1); // only tried once
    expect(t.errors).toEqual([]);
  });

  it('shows the stop on the board mid-game, with no buttons left', async () => {
    const t = await startedGame();
    expect(await t.controller.command({ userId: HOST, userName: 'h', channelId: CHANNEL, text: 'stop' })).toBeNull();
    await t.settle();
    expect(contains(board(t), 'Display U_HOST stopped the game.')).toBe(true);
    expect(buttonIds(board(t))).toEqual([]);
    expect(t.scheduler.pending).toBe(0);
  });
});

describe('SlackController: keeping the board at the bottom', () => {
  async function lobby() {
    const t = setup();
    await t.start();
    await t.click(ACTION.join, HOST);
    await t.click(ACTION.addBot, HOST);
    await t.click(ACTION.addBot, HOST);
    await t.settle();
    return t;
  }

  /** A game in round 1. The host never answers, so answering runs the full 60 seconds. */
  async function answering() {
    const t = await lobby();
    await t.click(ACTION.start, HOST);
    await t.settle();
    return t;
  }

  const boardTs = (t: ReturnType<typeof setup>) => t.controller.messages!.boardTs!;

  /** Moves the clock, letting queued Slack calls finish after each step. */
  async function wait(t: ReturnType<typeof setup>, ms: number) {
    t.scheduler.advance(ms);
    await t.settle();
  }

  it('reposts the board after 3 seconds of quiet: new board first, then the old one deleted', async () => {
    const t = await answering();
    const old = boardTs(t);
    t.chat();
    await wait(t, 2_000);
    t.chat(); // more chat restarts the quiet spell
    await wait(t, 2_999);
    expect(boardTs(t)).toBe(old);

    await wait(t, 1);
    const fresh = boardTs(t);
    expect(fresh).not.toBe(old);
    expect(t.slack.deleted).toEqual([old]);
    const postOrder = t.slack.api.chat.postMessage.mock.invocationCallOrder.at(-1)!;
    const deleteOrder = t.slack.api.chat.delete.mock.invocationCallOrder[0]!;
    expect(postOrder).toBeLessThan(deleteOrder);
    // The new board is a channel message, not a reply, and carries the whole game.
    expect(t.slack.posted.find((p) => p.ts === fresh)?.thread_ts).toBeUndefined();
    expect(buttonIds(t.board())).toEqual([ACTION.answer]);
    expect(contains(t.board(), 'Round 1 of 3')).toBe(true);

    // Countdown updates follow the board to its new place.
    await wait(t, 10_000);
    expect(t.slack.updates.at(-1)?.ts).toBe(fresh);
    expect(t.errors).toEqual([]);
  });

  it('reposts at most once every 10 seconds', async () => {
    const t = await answering();
    t.chat();
    await wait(t, 3_000);
    expect(t.slack.deleted).toHaveLength(1); // first repost at 3s

    await wait(t, 1_000);
    t.chat(); // quiet by 7s, but the last repost was at 3s
    await wait(t, 8_999);
    expect(t.slack.deleted).toHaveLength(1);
    await wait(t, 1);
    expect(t.slack.deleted).toHaveLength(2); // at 13s
  });

  it("doesn't repost in the last 5 seconds of a phase; the next phase starts at the bottom", async () => {
    const t = await answering();
    await wait(t, 53_000);
    t.chat(); // quiet at 56s, with 4s of answering left
    await wait(t, 6_999);
    expect(t.slack.deleted).toEqual([]);

    await wait(t, 1); // answering ends at 60s and voting starts on a fresh board
    expect(t.slack.deleted).toHaveLength(1);
    expect(contains(t.board(), 'Round 1 vote')).toBe(true);
    expect(t.errors).toEqual([]);
  });

  it('ignores thread replies, edits, deletions, app messages and other channels', async () => {
    const t = await answering();
    t.chat({ threadTs: 'ts1' });
    t.chat({ subtype: 'message_changed' });
    t.chat({ subtype: 'message_deleted' });
    t.chat({ botId: 'B_SLACKRONYMS' });
    t.chat({ userId: undefined });
    t.chat({ channelId: 'C_OTHER' });
    await wait(t, 10_000);
    expect(t.slack.deleted).toEqual([]);

    t.chat({ ts: 'parent', threadTs: 'parent' }); // a thread's parent is a channel message
    await wait(t, 3_000);
    expect(t.slack.deleted).toHaveLength(1);
  });

  it('moves the board when the game starts if people chatted in the lobby', async () => {
    const t = await lobby();
    const old = boardTs(t);
    t.chat();
    await wait(t, 5_000);
    expect(t.slack.deleted).toEqual([]); // the lobby stays put

    await t.click(ACTION.start, HOST);
    await t.settle();
    expect(t.slack.deleted).toEqual([old]);
    expect(contains(t.board(), 'Round 1 of 3')).toBe(true);
  });

  it('when time runs out during a repost, the closing update reaches the new board', async () => {
    const t = await answering();
    const old = boardTs(t);
    const post = t.slack.api.chat.postMessage.getMockImplementation()!;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    t.slack.api.chat.postMessage.mockImplementationOnce(async (args) => {
      await gate; // Slack is slow to post the new board...
      return post(args);
    });

    t.chat();
    t.scheduler.advance(3_000); // the repost starts
    t.scheduler.advance(57_000); // ...and answering ends meanwhile; voting starts
    release();
    await t.settle();

    expect(t.slack.deleted).toEqual([old]);
    expect(boardTs(t)).not.toBe(old);
    expect(contains(t.board(), 'Round 1 vote')).toBe(true);
    expect(t.slack.updates.filter((u) => u.ts === old && contains(u, 'vote'))).toEqual([]);
    expect(t.errors).toEqual([]); // no update hit the deleted board
  });

  it('refuses Submit and Vote buttons from an earlier round', async () => {
    const t = await answering();
    const gameId = t.game().id;
    for (let i = 0; i < 300 && t.game().roundNumber < 2; i++) t.scheduler.advance(1_000);
    await t.settle();
    expect(t.game().roundNumber).toBe(2);

    const press = (actionId: string, value: string) =>
      t.controller.action({ actionId, userId: HOST, userName: HOST, value, triggerId: 'x' });
    expect(await press(ACTION.answer, encodeValue(gameId, undefined, 1))).toBe('That round is over.');
    expect(await press(ACTION.vote, encodeValue(gameId, 'r1-1', 1))).toBe('That round is over.');
    expect(await press(ACTION.answer, encodeValue(gameId))).toBe('That round is over.'); // no round at all
    expect(t.slack.views).toHaveLength(0);
    expect(await press(ACTION.answer, encodeValue(gameId, undefined, 2))).toBeNull(); // this round's button works
  });

  it('says what to do above the buttons, and makes the last 10 seconds look urgent', async () => {
    const t = await lobby();
    await t.click(ACTION.start, HOST);
    await t.settle();
    expect(contains(t.board(), '👉 *Your move:* click *Submit answer*')).toBe(true);
    expect(contains(t.board(), '⏳ *60s* left')).toBe(true);

    await wait(t, 50_000); // 10 seconds left
    expect(contains(t.board(), '⏰ *10s left!*')).toBe(true);

    await wait(t, 10_000); // answering ends, voting starts
    expect(contains(t.board(), '👉 *Your move:* click *Vote*')).toBe(true);

    for (let i = 0; i < 120 && !contains(t.board(), 'Scores after round 1'); i++) await wait(t, 1_000);
    expect(contains(t.board(), 'Scores after round 1')).toBe(true);
    expect(contains(t.board(), 'Your move')).toBe(false);
  });
});

describe('SlackController: Slack being slow or refusing', () => {
  async function answering() {
    const t = setup();
    await t.start();
    await t.click(ACTION.join, HOST);
    await t.click(ACTION.addBot, HOST);
    await t.click(ACTION.addBot, HOST);
    await t.click(ACTION.start, HOST);
    await t.settle();
    return t;
  }

  async function wait(t: ReturnType<typeof setup>, ms: number) {
    t.scheduler.advance(ms);
    await t.settle();
  }

  const slackError = (code: string) => Object.assign(new Error(code), { data: { error: code } });

  it('counts files, /me messages and replies also sent to the channel as chat', async () => {
    for (const extra of [{ subtype: 'file_share' }, { subtype: 'me_message' }, { subtype: 'thread_broadcast', threadTs: 'ts1' }]) {
      const t = await answering();
      t.chat(extra);
      await wait(t, 3_000);
      expect(t.slack.deleted).toHaveLength(1);
    }
  });

  it('tries the repost again if Slack refuses the new board', async () => {
    const t = await answering();
    const old = t.controller.messages!.boardTs;
    t.slack.api.chat.postMessage.mockRejectedValueOnce(slackError('ratelimited'));
    t.chat();
    await wait(t, 3_000);
    expect(t.slack.deleted).toEqual([]);
    expect(t.controller.messages!.boardTs).toBe(old);
    expect(t.errors).toHaveLength(1);

    await wait(t, 10_000); // the next try, after the usual gap
    expect(t.slack.deleted).toEqual([old]);
  });

  it('keeps to the 10-second gap when a phase starts right after a repost', async () => {
    const t = await answering();
    t.chat();
    await wait(t, 3_000); // repost at 3s
    expect(t.slack.deleted).toHaveLength(1);
    await wait(t, 1_000);
    t.chat(); // 4s
    await wait(t, 1_000);
    t.controller.submitAnswer({ userId: HOST, privateMetadata: t.answerMeta(), text: t.validAnswer() });
    await wait(t, 0); // 5s: every human answered, so the bots answer and voting starts
    expect(contains(t.board(), 'Round 1 vote')).toBe(true); // updated in place
    expect(t.slack.deleted).toHaveLength(1);

    await wait(t, 7_999);
    expect(t.slack.deleted).toHaveLength(1);
    await wait(t, 1); // 13s: 10 seconds after the last repost
    expect(t.slack.deleted).toHaveLength(2);
    expect(contains(t.board(), 'Round 1 vote')).toBe(true);
  });

  it('keeps updating an answer form after a temporary Slack error', async () => {
    const t = await answering();
    await t.click(ACTION.answer, HOST); // V1
    t.slack.api.views.update.mockRejectedValueOnce(slackError('ratelimited'));
    await wait(t, 10_000);
    expect(t.errors).toHaveLength(1);
    await wait(t, 10_000);
    expect(contains(t.slack.viewUpdates.at(-1)!.view, '*40s* left')).toBe(true);
  });

  it('says so when Slack fails to open the answer form', async () => {
    const t = await answering();
    t.slack.api.views.open.mockRejectedValueOnce(slackError('expired_trigger_id'));
    expect(await t.click(ACTION.answer, HOST)).toContain("I couldn't open the answer form");
  });

  it('shows a form closed if answering ended while Slack was opening it', async () => {
    const t = await answering();
    t.slack.api.views.open.mockImplementationOnce(async () => {
      t.scheduler.advance(60_000); // time runs out meanwhile
      return { view: { id: 'V_LATE' } };
    });
    expect(await t.click(ACTION.answer, HOST)).toBeNull();
    await vi.waitFor(() => expect(t.slack.viewUpdates.find((u) => u.view_id === 'V_LATE')).toBeDefined());
    expect(contains(t.slack.viewUpdates.find((u) => u.view_id === 'V_LATE')!.view, 'Answers are closed')).toBe(true);
    await wait(t, 10_000);
    expect(t.slack.viewUpdates.filter((u) => u.view_id === 'V_LATE')).toHaveLength(1); // not tracked
  });

  it("doesn't keep a game the host stopped while it was being posted", async () => {
    const t = setup();
    const post = t.slack.api.chat.postMessage.getMockImplementation()!;
    t.slack.api.chat.postMessage.mockImplementationOnce(async (args) => {
      t.manager.current!.cancel(HOST); // stopped while the game message is posted
      return post(args);
    });
    expect(await t.start()).toBeNull();
    expect(t.controller.messages).toBeNull();
    expect(t.manager.current).toBeNull();
    expect(await t.start()).toBeNull(); // a new game starts cleanly
    expect(t.controller.messages).not.toBeNull();
  });

  it('marks the game message stopped if the board could not be posted', async () => {
    const t = setup();
    const post = t.slack.api.chat.postMessage.getMockImplementation()!;
    t.slack.api.chat.postMessage.mockImplementationOnce(post).mockRejectedValueOnce(slackError('channel_not_found'));
    expect(await t.start()).toContain('/invite @Slackronyms');
    expect(t.manager.current).toBeNull();
    await vi.waitFor(() => expect(contains(t.slack.current('ts1'), 'This game was stopped.')).toBe(true));
  });
  it("retries deleting an old board Slack wouldn't delete, and counts one already gone as deleted", async () => {
    const t = await answering();
    const old = t.controller.messages!.boardTs!;
    t.slack.api.chat.delete.mockRejectedValueOnce(slackError('ratelimited'));
    t.chat();
    await wait(t, 3_000);
    expect(t.slack.deleted).toEqual([]);
    expect(t.errors).toHaveLength(1);
    await wait(t, 7_000); // the next countdown update tries again first
    expect(t.slack.deleted).toEqual([old]);

    const second = t.controller.messages!.boardTs!;
    t.slack.api.chat.delete.mockRejectedValueOnce(slackError('message_not_found'));
    t.chat();
    await wait(t, 10_000);
    expect(t.errors).toHaveLength(1); // not_found is fine: it's gone
    expect(t.controller.messages!.boardTs).not.toBe(second);
  });

  it('merges reposts that pile up while Slack is slow', async () => {
    const t = await answering();
    t.chat();
    await wait(t, 3_000); // first repost
    const update = t.slack.api.chat.update.getMockImplementation()!;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    t.slack.api.chat.update.mockImplementationOnce(async (args) => {
      await gate; // the 10s countdown update hangs...
      return update(args);
    });
    t.scheduler.advance(7_000); // 10s
    t.chat();
    t.scheduler.advance(3_000); // 13s: a repost queues behind the stuck update
    t.chat();
    t.scheduler.advance(10_000); // 23s: another one would queue
    release();
    await t.settle();
    expect(t.slack.deleted).toHaveLength(2); // the first move, then one more, not two
    expect(t.errors).toEqual([]);
  });

  it("doesn't let a slow results thread hold up the board", async () => {
    const t = await answering();
    t.controller.submitAnswer({ userId: HOST, privateMetadata: t.answerMeta(), text: t.validAnswer() });
    await wait(t, 0); // voting
    const own = t.game().ownBallotId(HOST)!;
    await t.click(ACTION.vote, HOST, ['r1-1', 'r1-2', 'r1-3'].find((id) => id !== own)!);
    const post = t.slack.api.chat.postMessage.getMockImplementation()!;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    t.slack.api.chat.postMessage.mockImplementation(async (args) => {
      if (args.thread_ts) await gate; // Slack is slow with the thread
      return post(args);
    });
    t.scheduler.advance(0); // the bots vote; results go to the thread
    t.scheduler.advance(10_000); // round 2 starts
    await vi.waitFor(() => expect(contains(t.board(), 'Round 2 of 3')).toBe(true));
    release();
    await t.settle();
    expect(t.slack.find('Round 1 results').thread_ts).toBe('ts1');
  });
});
