/**
 * Hook callbacks that Claude Code calls back in this process.
 *
 * Claude Code builds the model request itself, so the application cannot edit
 * the system prompt before each model call. A UserPromptSubmit hook runs when
 * each console input arrives, before the first model request for it, and its
 * additionalContext is added to the conversation next to that input.
 */

import type { HookCallbackMatcher } from "@anthropic-ai/claude-agent-sdk";

import { PlanStorageError, loadPlans } from "./memory.js";
import { formatPlans } from "./prompts.js";

/** The plan list for one input, or an explanation when the database cannot be read. */
export function plansContext(database: string): string {
  try {
    return formatPlans(loadPlans(database));
  } catch (error) {
    if (error instanceof PlanStorageError) {
      return `Saved study plans are unavailable: ${error.message} Do not describe saved plans as known.`;
    }
    throw error;
  }
}

/** Query the plans again for every input, so a restart or another writer is seen. */
export function plansContextHook(database: string): HookCallbackMatcher {
  return {
    hooks: [
      (input) =>
        Promise.resolve(
          input.hook_event_name === "UserPromptSubmit"
            ? {
                hookSpecificOutput: {
                  hookEventName: "UserPromptSubmit" as const,
                  additionalContext: plansContext(database),
                },
              }
            : {},
        ),
    ],
  };
}
