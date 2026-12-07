import type { Block, ModalView } from './blocks.js';

/**
 * The few Slack Web API calls the game uses. Bolt's WebClient satisfies this,
 * and tests pass a small fake instead.
 */
export interface SlackApi {
  chat: {
    postMessage(
      args: {
        channel: string;
        text: string;
        blocks?: Block[];
        /** Posting under another name and icon needs the chat:write.customize scope. */
        username?: string;
        icon_emoji?: string;
      } & (
        | { thread_ts?: string }
        /** A thread reply that also shows in the channel. */
        | { thread_ts: string; reply_broadcast: boolean }
      ),
    ): Promise<{ ts?: string }>;
    update(args: { channel: string; ts: string; text: string; blocks: Block[] }): Promise<unknown>;
    /** Deletes one of the app's own messages (chat:write covers it). */
    delete(args: { channel: string; ts: string }): Promise<unknown>;
    postEphemeral(args: { channel: string; user: string; text: string }): Promise<unknown>;
  };
  users: {
    info(args: { user: string }): Promise<{
      user?: { name?: string; real_name?: string; profile?: { display_name?: string; real_name?: string } };
    }>;
  };
  views: {
    open(args: { trigger_id: string; view: ModalView }): Promise<{ view?: { id?: string } }>;
    update(args: { view_id: string; view: ModalView }): Promise<unknown>;
  };
}

export interface Logger {
  error(...args: unknown[]): void;
}

/** Looks up and caches display names. Falls back to the name Slack sent with the request. */
export class NameDirectory {
  private readonly cache = new Map<string, string>();

  constructor(
    private readonly api: SlackApi,
    private readonly logger: Logger,
  ) {}

  async nameOf(userId: string, fallback: string): Promise<string> {
    const cached = this.cache.get(userId);
    if (cached) return cached;
    let name = fallback;
    try {
      const { user } = await this.api.users.info({ user: userId });
      name = user?.profile?.display_name || user?.profile?.real_name || user?.real_name || user?.name || fallback;
    } catch (error) {
      this.logger.error(`Couldn't look up the name of ${userId}`, error);
    }
    this.cache.set(userId, name);
    return name;
  }
}

/** Runs async tasks one at a time, in order, so Slack messages are posted and updated in sequence. */
export class SerialQueue {
  private tail: Promise<void> = Promise.resolve();

  constructor(private readonly onError: (error: unknown) => void) {}

  /** Fire and forget: failures go to onError. */
  enqueue(task: () => Promise<unknown>): void {
    this.tail = this.tail.then(task).then(
      () => undefined,
      (error: unknown) => this.onError(error),
    );
  }

  /** Runs after everything already queued; the caller gets the result or the error. */
  run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(task);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  /** Resolves once everything queued so far has finished. */
  async idle(): Promise<void> {
    let seen: Promise<void>;
    do {
      seen = this.tail;
      await seen;
    } while (seen !== this.tail);
  }
}
