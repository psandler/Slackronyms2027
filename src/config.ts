export interface AppConfig {
  botToken: string;
  appToken: string;
}

/**
 * Reads Slack credentials from the environment and fails fast with a clear
 * message if they're missing or look wrong.
 */
export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const problems: string[] = [];

  const botToken = env['SLACK_BOT_TOKEN']?.trim() ?? '';
  const appToken = env['SLACK_APP_TOKEN']?.trim() ?? '';

  if (!botToken) problems.push('SLACK_BOT_TOKEN is not set');
  else if (!botToken.startsWith('xoxb-')) problems.push('SLACK_BOT_TOKEN should start with "xoxb-"');

  if (!appToken) problems.push('SLACK_APP_TOKEN is not set');
  else if (!appToken.startsWith('xapp-')) problems.push('SLACK_APP_TOKEN should start with "xapp-"');

  if (problems.length > 0) {
    throw new Error(`Invalid configuration (see .env.example):\n- ${problems.join('\n- ')}`);
  }

  return { botToken, appToken };
}
