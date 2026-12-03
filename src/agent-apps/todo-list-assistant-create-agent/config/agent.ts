/** Agent behavior settings, defined in code independently of model credentials. */

/** Configure summaries, persistent per-turn limits, history and approval policy. */
export interface AgentConfig {
  readonly summaryTriggerTokens: number;
  /** The built-in summarizer retains a message count, not complete user turns. */
  readonly summaryKeepMessages: number;
  /** Framework middleware hooks add graph steps to the standard loop. */
  readonly recursionLimit: number;
  readonly maxModelCallsPerTurn: number;
  readonly maxToolCallsPerTurn: number;
  readonly toolHistoryLimit: number;
  readonly approvalTools: readonly string[];
  /** Loaded skill instructions stay in model context; keep only the latest few. */
  readonly maxActiveSkills: number;
}

export const AGENT_CONFIG: AgentConfig = Object.freeze({
  summaryTriggerTokens: 500,
  summaryKeepMessages: 6,
  recursionLimit: 80,
  maxModelCallsPerTurn: 6,
  maxToolCallsPerTurn: 8,
  toolHistoryLimit: 10,
  approvalTools: Object.freeze(["delete_todo"]),
  maxActiveSkills: 2,
});
