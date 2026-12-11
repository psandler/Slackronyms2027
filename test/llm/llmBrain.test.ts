import { describe, expect, it } from 'vitest';
import { findPersona } from '../../src/game/personas.js';
import { seededRandom } from '../../src/game/random.js';
import type { ChatClient, ChatOptions } from '../../src/llm/client.js';
import { LlmBrain, VOTE_TEMPERATURE } from '../../src/llm/llmBrain.js';
import { answerPattern, cleanComment, isCleanBotAnswer } from '../../src/llm/prompts.js';

describe('bot answer rules', () => {
  const letters = ['O', 'V', 'P', 'Y', 'J'];

  it('rejects glued-together words', () => {
    expect(isCleanBotAnswer(letters, 'Overpaid VIPsjumpingyarn puzzlesjoyfully yetpitifully jogging')).toBe(false);
    expect(isCleanBotAnswer(['J', 'I', 'K', 'T'], 'Just In-KindTaxesDue klandingOnTheSt tage')).toBe(false);
    expect(isCleanBotAnswer(['P', 'J'], 'Puzzlesjoyfully Jog')).toBe(false); // 15 letters: too long to be one word
  });

  it('accepts ordinary answers, with apostrophes and closing punctuation', () => {
    expect(isCleanBotAnswer(letters, 'Octopuses Vomit Purple Yogurt Juice')).toBe(true);
    expect(isCleanBotAnswer(['J', 'I', 'K', 'T'], "Just In Kid's Toilet!")).toBe(true);
    expect(isCleanBotAnswer(['O', 'R', 'T'], 'overtime rejected today')).toBe(true);
  });

  it('gives the model a pattern that matches the same rule', () => {
    const pattern = new RegExp(answerPattern(['P', 'W']));
    expect(pattern.test('Poor Wretch!')).toBe(true);
    expect(pattern.test('Poor WretchedKing')).toBe(false);
    expect(pattern.test('Poor Wretched-king')).toBe(false);
  });

  it('tidies vote comments', () => {
    expect(cleanComment('  Hark!\n What   tragedy 享 ')).toBe('Hark! What tragedy');
    const long = cleanComment('word '.repeat(80));
    expect(long.length).toBeLessThanOrEqual(201);
    expect(long.endsWith('…')).toBe(true);
  });
});

/** A fake chat server: replies are queued per kind of request. */
function fakeClient(replies: { drafts?: string[]; judge?: number; vote?: { thoughts?: string; choice: number; comment: string } }) {
  const calls: { system: string; user: string; options: ChatOptions | undefined }[] = [];
  const client: ChatClient = {
    async chat(_model, system, user, options) {
      calls.push({ system, user, options });
      const props = (options?.schema as { properties?: Record<string, unknown> } | undefined)?.properties ?? {};
      let content: string;
      if ('answers' in props) content = JSON.stringify({ answers: replies.drafts ?? [] });
      else if ('comment' in props) content = JSON.stringify(replies.vote);
      else content = JSON.stringify({ choice: replies.judge ?? 1 });
      return { content, wallMs: 1, tokensPerSec: undefined };
    },
  };
  return { client, calls };
}

const ballotLetters = ['B', 'U', 'E', 'I'];

describe('LlmBrain', () => {
  it('writes drafts in the persona’s style, drops unclean ones, and puts the one it judges best first', async () => {
    const { client, calls } = fakeClient({
      drafts: ['Bears Use Eucalyptus Ice', 'BearsUse Evil Inventions Ice', 'Bold Ursus Eats Ice!', 'nope'],
      judge: 2,
    });
    const brain = new LlmBrain({ client, model: 'm', random: seededRandom(1) });
    const answer = await brain.answer({ botId: 'bot-1', persona: findPersona('granny'), letters: ballotLetters });

    expect(calls).toHaveLength(2);
    expect(calls[0]!.system).toContain('you are a wholesome grandma');
    const judged = calls[1]!.user.split('\n').filter((l) => /^\d\. /.test(l)).map((l) => l.slice(3));
    expect([...judged].sort()).toEqual(['Bears Use Eucalyptus Ice', 'Bold Ursus Eats Ice!']);
    expect(answer).toEqual([judged[1], judged[0]]); // the judge picked draft 2; the other is a spare
  });

  it('skips judging when only one draft is clean, and throws when none are', async () => {
    const one = new LlmBrain({ client: fakeClient({ drafts: ['Bears Use Eucalyptus Ice', 'junk'] }).client, model: 'm', random: seededRandom(1) });
    expect(await one.answer({ botId: 'b', persona: undefined, letters: ballotLetters })).toEqual(['Bears Use Eucalyptus Ice']);

    const none = new LlmBrain({ client: fakeClient({ drafts: ['BearsUseEucalyptus I x y'] }).client, model: 'm', random: seededRandom(1) });
    await expect(none.answer({ botId: 'b', persona: undefined, letters: ballotLetters })).rejects.toThrow(/No clean drafts/);
  });

  it('votes on its own shuffled ballot and maps the choice back to the right entry', async () => {
    const ballot = [
      { id: 'r1-1', text: 'Bears Use Eucalyptus Ice' },
      { id: 'r1-2', text: 'Babies Use Excuse Ice!' },
      { id: 'r1-3', text: 'Bold Ursus Eats Ice!' },
    ];
    const { client, calls } = fakeClient({ vote: { thoughts: 'All complete; 3 is best.', choice: 3, comment: ' HOLY COW, WHAT A PLAY! ' } });
    const brain = new LlmBrain({ client, model: 'm', random: seededRandom(4) });
    const decision = await brain.vote({ botId: 'b', persona: findPersona('sports'), letters: ballotLetters, ballot });

    const third = calls[0]!.user.split('\n').find((l) => l.startsWith('3. '))!.slice(3);
    expect(decision).toEqual({ ballotId: ballot.find((b) => b.text === third)!.id, comment: 'HOLY COW, WHAT A PLAY!' });
    expect(calls[0]!.system).toContain('excitable sports commentator');
  });

  it('judges by the same idea of a good answer the players write to, reasoning before it picks', async () => {
    const ballot = [{ id: 'r1-1', text: 'Bears Use Eucalyptus Ice' }];
    const { client, calls } = fakeClient({ vote: { thoughts: 'Only one.', choice: 1, comment: 'Fine.' } });
    const brain = new LlmBrain({ client, model: 'm', random: seededRandom(4) });
    await brain.vote({ botId: 'b', persona: findPersona('punster'), letters: ballotLetters, ballot });
    await brain.answer({ botId: 'b', persona: undefined, letters: ballotLetters }).catch(() => undefined);

    const [vote, draft] = calls;
    // The vote's system prompt carries the player's definition of a good answer, word for word.
    const definition = draft!.system.split('\n').filter((l) => /^\d\. /.test(l));
    expect(definition.length).toBeGreaterThan(0);
    for (const rule of definition) expect(vote!.system).toContain(rule);
    // The persona only gives the comment its voice; it doesn't set the taste.
    expect(vote!.system).toMatch(/not the one that suits your own taste/);
    expect(vote!.system).toContain("comment on your pick in character: you are a pun lover who can't resist wordplay");
    // "thoughts" comes before "choice", so the model judges before it commits.
    const props = Object.keys((vote!.options!.schema as { properties: object }).properties);
    expect(props).toEqual(['thoughts', 'choice', 'comment']);
    expect(vote!.options!.temperature).toBe(VOTE_TEMPERATURE);
  });

  it('throws on a vote outside the ballot', async () => {
    const brain = new LlmBrain({ client: fakeClient({ vote: { choice: 9, comment: 'x' } }).client, model: 'm', random: seededRandom(4) });
    await expect(
      brain.vote({ botId: 'b', persona: undefined, letters: ballotLetters, ballot: [{ id: 'r1-1', text: 'Bears Use Eucalyptus Ice' }] }),
    ).rejects.toThrow(/Unusable vote/);
  });
});
