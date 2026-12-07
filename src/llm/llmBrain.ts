import type { AnswerRequest, BotBrain, VoteDecision, VoteRequest } from '../game/bots.js';
import { shuffle, type Random } from '../game/random.js';
import { parseJson, type ChatClient } from './client.js';
import { answerPattern, cleanComment, isCleanBotAnswer, playerSystem, showLetters, voterSystem } from './prompts.js';

export interface LlmBrainOptions {
  client: ChatClient;
  model: string;
  random: Random;
  /** Drafts per answer; the bot then picks its funniest. */
  drafts?: number;
}

/**
 * A bot brain backed by a local LLM. Answers are "best of N": the bot writes several drafts in
 * its persona's style (with each word's first letter enforced), drops any that aren't clean,
 * and picks its funniest. Votes come with a short in-character reason.
 * Any failure throws; the BotDriver then falls back to the word list.
 */
export class LlmBrain implements BotBrain {
  private readonly drafts: number;

  constructor(private readonly options: LlmBrainOptions) {
    this.drafts = options.drafts ?? 5;
  }

  async answer({ persona, letters, signal }: AnswerRequest): Promise<string[]> {
    const system = playerSystem(persona);
    const draftSchema = {
      type: 'object',
      properties: {
        answers: {
          type: 'array',
          items: { type: 'string', pattern: answerPattern(letters) },
          minItems: this.drafts,
          maxItems: this.drafts,
        },
      },
      required: ['answers'],
      additionalProperties: false,
    };
    const drafted = await this.chat(system, `Letters: ${showLetters(letters)}\nWrite ${this.drafts} different answers. Reply as JSON.`, {
      schema: draftSchema,
      maxTokens: 400,
      ...(signal ? { signal } : {}),
    });
    const raw = parseJson<{ answers?: unknown }>(drafted)?.answers;
    const clean = [...new Set((Array.isArray(raw) ? raw : []).filter((a): a is string => typeof a === 'string'))]
      .map((a) => a.trim())
      .filter((a) => isCleanBotAnswer(letters, a));
    if (clean.length === 0) throw new Error(`No clean drafts for ${showLetters(letters)}: ${drafted.slice(0, 200)}`);
    if (clean.length === 1) return clean;

    const order = shuffle(this.options.random, clean);
    const choice = await this.pickNumber(
      system,
      `Letters: ${showLetters(letters)}\nYour drafts:\n${numbered(order)}\nWhich draft is funniest? Reply as JSON.`,
      order.length,
      signal,
    );
    // The favorite first; the other drafts are spares in case another player already wrote it.
    const best = order[choice - 1] ?? order[0]!;
    return [best, ...order.filter((a) => a !== best)];
  }

  async vote({ persona, letters, ballot, signal }: VoteRequest): Promise<VoteDecision> {
    // Each bot sees its own order, so a model's lean toward the first entry evens out.
    const order = shuffle(this.options.random, ballot);
    const schema = {
      type: 'object',
      properties: {
        choice: { type: 'integer', enum: order.map((_, i) => i + 1) },
        reason: { type: 'string', maxLength: 300 },
      },
      required: ['choice', 'reason'],
      additionalProperties: false,
    };
    const reply = await this.chat(
      voterSystem(persona),
      `Letters: ${showLetters(letters)}\nAnswers:\n${numbered(order.map((b) => b.text))}\nVote for the one you find funniest, and give a reason in character, in one sentence of at most 20 words. Reply as JSON.`,
      { schema, temperature: 0.7, maxTokens: 200, ...(signal ? { signal } : {}) },
    );
    const parsed = parseJson<{ choice?: unknown; reason?: unknown }>(reply);
    const picked = typeof parsed?.choice === 'number' ? order[parsed.choice - 1] : undefined;
    if (!picked) throw new Error(`Unusable vote: ${reply.slice(0, 200)}`);
    const comment = typeof parsed?.reason === 'string' ? cleanComment(parsed.reason) : '';
    return comment ? { ballotId: picked.id, comment } : { ballotId: picked.id };
  }

  private async pickNumber(system: string, user: string, count: number, signal: AbortSignal | undefined): Promise<number> {
    const schema = {
      type: 'object',
      properties: { choice: { type: 'integer', enum: Array.from({ length: count }, (_, i) => i + 1) } },
      required: ['choice'],
      additionalProperties: false,
    };
    const reply = await this.chat(system, user, { schema, temperature: 0.3, maxTokens: 50, ...(signal ? { signal } : {}) });
    const choice = parseJson<{ choice?: unknown }>(reply)?.choice;
    return typeof choice === 'number' && choice >= 1 && choice <= count ? choice : 1;
  }

  private async chat(system: string, user: string, options: Parameters<ChatClient['chat']>[3]): Promise<string> {
    return (await this.options.client.chat(this.options.model, system, user, options)).content;
  }
}

function numbered(lines: readonly string[]): string {
  return lines.map((line, i) => `${i + 1}. ${line}`).join('\n');
}
