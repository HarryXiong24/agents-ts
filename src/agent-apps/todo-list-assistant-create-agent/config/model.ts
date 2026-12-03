/** Model credentials and client settings. */

/** Model credentials and settings passed to the model factory. */
export interface ModelConfig {
  readonly apiKey: string;
  readonly model: string;
  readonly baseUrl: string;
  readonly temperature: number;
  /** Milliseconds allowed for one provider request. */
  readonly timeoutMs: number;
  /**
   * LangChain's AsyncCaller retries after the initial request: 1 allows at most 2
   * attempts. No graph-node or tool retry loop is layered on top of this setting.
   */
  readonly maxRetries: number;
}

export type EnvValues = Readonly<Record<string, string | undefined>>;

/** Validate credentials and choose model defaults from already-loaded values. */
export function parseModelConfig(env: EnvValues, envFile: string): ModelConfig {
  const apiKey = env.GROQ_API_KEY;
  if (!apiKey) {
    throw new Error(`Set GROQ_API_KEY in ${envFile}.`);
  }
  return {
    apiKey,
    model: env.AGENT_MODEL || "openai/gpt-oss-20b",
    baseUrl: env.GROQ_BASE_URL || "https://api.groq.com",
    temperature: 0,
    timeoutMs: 30_000,
    maxRetries: 1,
  };
}
