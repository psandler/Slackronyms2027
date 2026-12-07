/**
 * A tiny client for OpenAI-compatible chat servers (LM Studio, Ollama).
 */

export interface ChatResult {
  content: string;
  wallMs: number;
  /** Generated tokens per second: from the server's stats if it gives them, else tokens over wall time. */
  tokensPerSec: number | undefined;
}

export interface ChatOptions {
  /** A JSON schema the reply must match (structured output). */
  schema?: object;
  temperature?: number;
  maxTokens?: number;
  /** Cancels the request, for example when the bot's answer is no longer wanted. */
  signal?: AbortSignal;
}

export interface LlmClientOptions {
  baseUrl: string;
  /** Sends reasoning_effort "none", for models that think by default (such as Qwen3.5). */
  noThink: boolean;
  timeoutMs?: number;
}

interface ChatCompletionResponse {
  choices?: { message?: { content?: string | null } }[];
  usage?: { completion_tokens?: number };
  stats?: { tokens_per_second?: number }; // LM Studio extra, when present
  error?: string | { message?: string };
}

export function createLlmClient(options: LlmClientOptions) {
  const baseUrl = options.baseUrl.replace(/\/$/, '');
  const timeoutMs = options.timeoutMs ?? 120_000;

  async function chat(model: string, system: string, user: string, chatOptions: ChatOptions = {}): Promise<ChatResult> {
    const body: Record<string, unknown> = {
      model,
      stream: false,
      temperature: chatOptions.temperature ?? 0.9,
      max_tokens: chatOptions.maxTokens ?? 200,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
    };
    if (options.noThink) body.reasoning_effort = 'none';
    if (chatOptions.schema) {
      body.response_format = { type: 'json_schema', json_schema: { name: 'reply', strict: true, schema: chatOptions.schema } };
    }

    const started = performance.now();
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: chatOptions.signal ? AbortSignal.any([AbortSignal.timeout(timeoutMs), chatOptions.signal]) : AbortSignal.timeout(timeoutMs),
    });
    // Read the body as text first: an error page may not be JSON, and the status should still show.
    const raw = await res.text();
    const wallMs = performance.now() - started;
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${errorMessage(raw)}`);
    let json: ChatCompletionResponse;
    try {
      json = JSON.parse(raw) as ChatCompletionResponse;
    } catch {
      throw new Error(`HTTP ${res.status}: not JSON: ${raw.slice(0, 200)}`);
    }
    if (json.error) throw new Error(`HTTP ${res.status}: ${errorMessage(raw)}`);
    const tokens = json.usage?.completion_tokens;
    const tokensPerSec = json.stats?.tokens_per_second ?? (tokens ? tokens / (wallMs / 1000) : undefined);
    return { content: stripThinking(json.choices?.[0]?.message?.content ?? ''), wallMs, tokensPerSec };
  }

  async function listModels(): Promise<string[]> {
    const res = await fetch(`${baseUrl}/models`, { signal: AbortSignal.timeout(10_000) });
    const json = (await res.json()) as { data?: { id: string }[] };
    return (json.data ?? []).map((m) => m.id);
  }

  return { baseUrl, chat, listModels };
}

/** The error message from a server's reply: its JSON error if it has one, else the start of the body. */
function errorMessage(raw: string): string {
  try {
    const error = (JSON.parse(raw) as ChatCompletionResponse).error;
    const message = typeof error === 'string' ? error : error?.message;
    if (message) return message;
  } catch {
    // not JSON; fall through
  }
  return raw.trim().slice(0, 200) || 'request failed';
}

export function stripThinking(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
}

export function parseJson<T>(text: string): T | undefined {
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
}

/** The part of the client the bots use, so tests can pass a fake. */
export type ChatClient = Pick<ReturnType<typeof createLlmClient>, 'chat'>;
