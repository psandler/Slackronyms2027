export interface LlmConfig {
  /** An OpenAI-compatible server, such as LM Studio at http://localhost:1234/v1. */
  baseUrl: string;
  model: string;
  /** Sends reasoning_effort "none", for models that think by default (such as Qwen3.5). */
  noThink: boolean;
}

export interface AppConfig {
  botToken: string;
  appToken: string;
  /** Null means bots use the word list. */
  llm: LlmConfig | null;
}

/**
 * Reads Slack credentials and the optional LLM settings from the environment, and fails fast
 * with a clear message if anything is missing or looks wrong.
 */
export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const problems: string[] = [];

  const botToken = env['SLACK_BOT_TOKEN']?.trim() ?? '';
  const appToken = env['SLACK_APP_TOKEN']?.trim() ?? '';

  if (!botToken) problems.push('SLACK_BOT_TOKEN is not set');
  else if (!botToken.startsWith('xoxb-')) problems.push('SLACK_BOT_TOKEN should start with "xoxb-"');

  if (!appToken) problems.push('SLACK_APP_TOKEN is not set');
  else if (!appToken.startsWith('xapp-')) problems.push('SLACK_APP_TOKEN should start with "xapp-"');

  let llm: LlmConfig | null = null;
  const baseUrl = env['LLM_BASE_URL']?.trim() ?? '';
  const model = env['LLM_MODEL']?.trim() ?? '';
  if (baseUrl) {
    if (!/^https?:\/\//.test(baseUrl)) problems.push('LLM_BASE_URL should start with "http://" or "https://"');
    if (!model) problems.push('LLM_MODEL is not set (needed when LLM_BASE_URL is set)');
    const noThink = ['1', 'true', 'yes'].includes(env['LLM_NO_THINK']?.trim().toLowerCase() ?? '');
    llm = { baseUrl, model, noThink };
  }

  if (problems.length > 0) {
    throw new Error(`Invalid configuration (see .env.example):\n- ${problems.join('\n- ')}`);
  }

  return { botToken, appToken, llm };
}
