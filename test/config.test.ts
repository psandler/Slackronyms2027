import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

describe('loadConfig', () => {
  it('returns trimmed tokens when both are valid', () => {
    const config = loadConfig({ SLACK_BOT_TOKEN: ' xoxb-1 ', SLACK_APP_TOKEN: 'xapp-2' });
    expect(config).toEqual({ botToken: 'xoxb-1', appToken: 'xapp-2' });
  });

  it('reports every missing token at once', () => {
    expect(() => loadConfig({})).toThrow(/SLACK_BOT_TOKEN is not set[\s\S]*SLACK_APP_TOKEN is not set/);
  });

  it('rejects tokens with the wrong prefix (e.g. swapped)', () => {
    expect(() => loadConfig({ SLACK_BOT_TOKEN: 'xapp-1', SLACK_APP_TOKEN: 'xoxb-2' })).toThrow(/xoxb-[\s\S]*xapp-/);
  });
});
