/** Agent settings edited directly in code rather than loaded from .env. */

/** Configure summaries, execution limits, and tools requiring human approval. */
export interface AgentConfig {
  /** Trigger compression when estimated conversation history reaches this threshold. */
  readonly summaryTriggerTokens: number;
  /** Keep this many completed user turns verbatim, in addition to the current turn. */
  readonly summaryKeepTurns: number;
  /** Limit graph steps per invocation, including summary, model, tools, and draft. */
  readonly recursionLimit: number;
  /** Completed calls to the ReAct model node; summaries and drafts are excluded. */
  readonly maxModelCallsPerTurn: number;
  /** Individual requests handled by completed tool batches, not batch count. */
  readonly maxToolCallsPerTurn: number;
  /** Retain this many recent tool executions in each conversation's State. */
  readonly toolHistoryLimit: number;
  /** Pause these tools before execution; the console supplies approval decisions. */
  readonly approvalTools: readonly string[];
  /** Retain only the most recently loaded skill instructions per conversation. */
  readonly maxActiveSkills: number;
}

/** One shared object; creating it does not read files or require model credentials. */
export const AGENT_CONFIG: AgentConfig = Object.freeze({
  summaryTriggerTokens: 500,
  summaryKeepTurns: 2,
  recursionLimit: 20,
  maxModelCallsPerTurn: 6,
  maxToolCallsPerTurn: 8,
  toolHistoryLimit: 10,
  approvalTools: Object.freeze(["delete_todo"]),
  maxActiveSkills: 2,
});
