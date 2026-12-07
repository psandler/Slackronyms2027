import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLlmClient } from '../../src/llm/client.js';

const client = () => createLlmClient({ baseUrl: 'http://llm.test/v1', noThink: false, timeoutMs: 5_000 });
const reply = (status: number, body: string) => vi.fn(async () => new Response(body, { status }));

afterEach(() => vi.unstubAllGlobals());

describe('LLM client', () => {
  it('reports the status and the start of a non-JSON error page', async () => {
    vi.stubGlobal('fetch', reply(502, '<html>Bad Gateway</html>'));
    await expect(client().chat('m', 'sys', 'user')).rejects.toThrow('HTTP 502: <html>Bad Gateway</html>');
  });

  it("reports a JSON error's message", async () => {
    vi.stubGlobal('fetch', reply(400, JSON.stringify({ error: { message: 'model not loaded' } })));
    await expect(client().chat('m', 'sys', 'user')).rejects.toThrow('HTTP 400: model not loaded');
  });

  it('returns the reply on success', async () => {
    vi.stubGlobal('fetch', reply(200, JSON.stringify({ choices: [{ message: { content: 'Hi' } }] })));
    expect((await client().chat('m', 'sys', 'user')).content).toBe('Hi');
  });

  it('passes a cancel signal through to the request', async () => {
    const fetch = vi.fn(async (_url: string, init: RequestInit) => {
      expect(init.signal?.aborted).toBe(true);
      throw new DOMException('aborted', 'AbortError');
    });
    vi.stubGlobal('fetch', fetch);
    const abort = new AbortController();
    abort.abort();
    await expect(client().chat('m', 'sys', 'user', { signal: abort.signal })).rejects.toThrow('aborted');
    expect(fetch).toHaveBeenCalledOnce();
  });
});
