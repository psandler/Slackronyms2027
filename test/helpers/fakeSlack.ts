import { vi } from 'vitest';
import type { Block, ModalView } from '../../src/slack/blocks.js';
import type { SlackApi } from '../../src/slack/slackApi.js';

export interface PostedMessage {
  channel: string;
  ts: string;
  text: string;
  blocks: Block[];
  thread_ts?: string;
  username?: string;
  icon_emoji?: string;
}

type PostArgs = Parameters<SlackApi['chat']['postMessage']>[0];

/** A fake Slack Web API that records what the app posts and updates. */
export function createFakeSlack() {
  let counter = 0;
  const posted: PostedMessage[] = [];
  const updates: PostedMessage[] = [];
  /** Timestamps of deleted messages: updating one fails, as in Slack. */
  const deleted: string[] = [];
  const views: ModalView[] = [];
  const viewUpdates: { view_id: string; view: ModalView }[] = [];
  /** Views the user has closed: updating one fails, as in Slack. */
  const closedViews = new Set<string>();

  const api = {
    chat: {
      postMessage: vi.fn(async (args: PostArgs) => {
        const ts = `ts${++counter}`;
        posted.push({ ...args, blocks: args.blocks ?? [], ts });
        return { ts };
      }),
      update: vi.fn(async (args: PostedMessage) => {
        if (deleted.includes(args.ts)) throw Object.assign(new Error('message_not_found'), { data: { error: 'message_not_found' } });
        updates.push(args);
        return {};
      }),
      delete: vi.fn(async ({ ts }: { channel: string; ts: string }) => {
        deleted.push(ts);
        return {};
      }),
      postEphemeral: vi.fn(async () => ({})),
    },
    users: {
      info: vi.fn(async ({ user }: { user: string }) => ({ user: { name: user, profile: { display_name: `Display ${user}` } } })),
    },
    views: {
      open: vi.fn(async ({ view }: { trigger_id: string; view: ModalView }) => {
        views.push(view);
        return { view: { id: `V${views.length}` } };
      }),
      update: vi.fn(async (args: { view_id: string; view: ModalView }) => {
        if (closedViews.has(args.view_id)) throw Object.assign(new Error('not_found'), { data: { error: 'not_found' } });
        viewUpdates.push(args);
        return {};
      }),
    },
  } satisfies SlackApi;

  /** The latest content of a message: its last update, or what was first posted. */
  const current = (ts: string): PostedMessage => {
    const found = updates.filter((u) => u.ts === ts).at(-1) ?? posted.find((p) => p.ts === ts);
    if (!found) throw new Error(`No message ${ts}`);
    return found;
  };

  /** The first posted message whose blocks contain the text. */
  const find = (needle: string): PostedMessage => {
    const found = posted.find((p) => contains(p, needle));
    if (!found) throw new Error(`No posted message contains "${needle}"`);
    return found;
  };

  return { api, posted, updates, deleted, views, viewUpdates, closedViews, current, find };
}

/** Whether a message's blocks contain the text anywhere. */
export function contains(message: { blocks: unknown }, needle: string): boolean {
  return JSON.stringify(message.blocks).includes(needle);
}

/** Every action_id on buttons in a message. */
export function buttonIds(message: { blocks: Block[] }): string[] {
  return JSON.stringify(message.blocks).match(/"action_id":"[^"]+"/g)?.map((m) => m.slice(13, -1)) ?? [];
}
