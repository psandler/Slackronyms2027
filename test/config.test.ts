import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

describe('loadConfig', () => {
  it('returns trimmed tokens when both are valid', () => {
    const config = loadConfig({ SLACK_BOT_TOKEN: ' xoxb-1 ', SLACK_APP_TOKEN: 'xapp-2' });
    expect(config).toEqual({ botToken: 'xoxb-1', appToken: 'xapp-2', llm: null });
  });

  const tokens = { SLACK_BOT_TOKEN: 'xoxb-1', SLACK_APP_TOKEN: 'xapp-2' };

  it('reads the optional LLM settings', () => {
    const config = loadConfig({ ...tokens, LLM_BASE_URL: ' http://localhost:1234/v1 ', LLM_MODEL: 'qwen/qwen3.5-9b', LLM_NO_THINK: 'TRUE' });
    expect(config.llm).toEqual({ baseUrl: 'http://localhost:1234/v1', model: 'qwen/qwen3.5-9b', noThink: true });
    expect(loadConfig({ ...tokens, LLM_BASE_URL: 'http://x', LLM_MODEL: 'm' }).llm?.noThink).toBe(false);
  });

  it('needs a model and a real URL when LLM_BASE_URL is set', () => {
    expect(() => loadConfig({ ...tokens, LLM_BASE_URL: 'localhost:1234' })).toThrow(/LLM_BASE_URL should start[\s\S]*LLM_MODEL is not set/);
  });

  it('reports every missing token at once', () => {
    expect(() => loadConfig({})).toThrow(/SLACK_BOT_TOKEN is not set[\s\S]*SLACK_APP_TOKEN is not set/);
  });

  it('rejects tokens with the wrong prefix (e.g. swapped)', () => {
    expect(() => loadConfig({ SLACK_BOT_TOKEN: 'xapp-1', SLACK_APP_TOKEN: 'xoxb-2' })).toThrow(/xoxb-[\s\S]*xapp-/);
  });
});
