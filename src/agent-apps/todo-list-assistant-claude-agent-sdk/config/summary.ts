/** When older conversation is replaced by a summary. */

import type { EnvValues } from "./model.js";

export interface SummaryConfig {
  /**
   * Summarize when the estimated tokens of the saved messages since the last
   * summary, plus the new input, reach this number. System instructions, the
   * todo list and tool schemas are not counted.
   */
  readonly triggerTokens: number;
}

export const DEFAULT_SUMMARY_TRIGGER_TOKENS = 500;

/** An absent value uses the default; an explicit invalid value stops startup. */
export function parseSummaryConfig(env: EnvValues, envFile: string): SummaryConfig {
  const raw = env.SUMMARY_TRIGGER_TOKENS?.trim();
  if (!raw) {
    return { triggerTokens: DEFAULT_SUMMARY_TRIGGER_TOKENS };
  }
  if (!/^[1-9]\d*$/.test(raw)) {
    throw new Error(`SUMMARY_TRIGGER_TOKENS must be a positive integer in ${envFile}.`);
  }
  return { triggerTokens: Number(raw) };
}
