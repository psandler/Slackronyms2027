import { describe, expect, it } from 'vitest';
import { BotDriver, WordListBrain, type BotBrain } from '../../src/game/bots.js';
import { Game } from '../../src/game/game.js';
import { GameManager } from '../../src/game/manager.js';
import { seededRandom } from '../../src/game/random.js';
import { SlackController } from '../../src/slack/controller.js';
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
      value: encodeValue(manager.current?.id ?? 'none', arg),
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

  return { slack, scheduler, manager, controller, errors, start, click, settle, game, answerMeta, validAnswer };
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
    expect(t.slack.posted).toHaveLength(1);
    const lobby = t.slack.posted[0]!;
    expect(lobby.channel).toBe(CHANNEL);
    expect(contains(lobby, 'Hosted by Display U_HOST')).toBe(true);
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
    const lobby = t.slack.current('ts1');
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
    const lobby = t.slack.current('ts1');
    expect(contains(lobby, 'Players (2/8):* Display U_ALICE, ')).toBe(true);
    expect(contains(lobby, ' (bot)')).toBe(true);
  });

  it('offers a bot picker with every persona not yet seated, and adds the one picked', async () => {
    const t = setup();
    await t.start();
    await t.settle();
    const options = () => JSON.stringify(t.slack.current('ts1').blocks);
    expect(options()).toContain('🎲 Surprise me');
    expect(options()).toContain('🍝 Chef Gusto: food critic');

    expect(await t.click(ACTION.addBot, HOST, 'foodie')).toBeNull();
    await t.settle();
    expect(contains(t.slack.current('ts1'), 'Players (1/8):* 🍝 Chef Gusto (bot)')).toBe(true);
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
    expect(buttonIds(t.slack.current('ts1'))).toEqual([ACTION.join, ACTION.leave, ACTION.start, ACTION.cancel]);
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
  const board = (t: ReturnType<typeof setup>) => t.slack.current('ts1');

  it('turns the lobby board into the round, with a Submit button and the scores', async () => {
    const t = await startedGame();
    expect(t.slack.posted.filter((p) => !p.thread_ts)).toHaveLength(1); // nothing new in the channel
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

    // During the next round, the board still shows how the last one went.
    t.scheduler.advance(10_000);
    await t.settle();
    expect(contains(board(t), 'Round 2 of 3')).toBe(true);
    expect(contains(board(t), 'Last round (1:')).toBe(true);
    expect(t.slack.posted.filter((p) => !p.thread_ts)).toHaveLength(1);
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
    expect(over).toMatchObject({ thread_ts: 'ts1', reply_broadcast: true }); // in the channel too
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
