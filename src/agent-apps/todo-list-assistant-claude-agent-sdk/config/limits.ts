/** Per-turn limits, edited here in code rather than loaded from .env, as in Python. */

export interface TurnLimits {
  /** Model requests of the conversation per input; summaries and drafts are separate queries. */
  readonly maxModelCalls: number;
  /** Individual tool calls per input, not batches. */
  readonly maxToolCalls: number;
}

export const TURN_LIMITS: TurnLimits = { maxModelCalls: 6, maxToolCalls: 8 };

/** Skills per conversation whose reference files read_skill_file may read: the most recently loaded. */
export const MAX_ACTIVE_SKILLS = 2;
