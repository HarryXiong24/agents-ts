/** Groq model credentials and client settings. */

export type EnvValues = Readonly<Record<string, string | undefined>>;

/** Settings for the Groq model that Claude Code talks to through the bridge. */
export interface ModelConfig {
  readonly apiKey: string;
  readonly model: string;
  /** Groq's root URL; the bridge calls its OpenAI-compatible API under /openai/v1. */
  readonly baseUrl: string;
  readonly temperature: number;
  /** Milliseconds allowed for one model request. */
  readonly timeoutMs: number;
  /**
   * Retries after the initial request: 1 allows at most 2 attempts. Claude Code
   * performs them (CLAUDE_CODE_MAX_RETRIES); the bridge itself never retries.
   */
  readonly maxRetries: number;
}

/** Validate credentials and choose model defaults from already-loaded values. */
export function parseModelConfig(env: EnvValues, envFile: string): ModelConfig {
  const apiKey = env.GROQ_API_KEY;
  if (!apiKey) {
    throw new Error(`Set GROQ_API_KEY in ${envFile}.`);
  }
  return {
    apiKey,
    model: env.AGENT_MODEL || "openai/gpt-oss-20b",
    baseUrl: (env.GROQ_BASE_URL || "https://api.groq.com").replace(/\/+$/, ""),
    temperature: 0,
    timeoutMs: 30_000,
    maxRetries: 1,
  };
}
