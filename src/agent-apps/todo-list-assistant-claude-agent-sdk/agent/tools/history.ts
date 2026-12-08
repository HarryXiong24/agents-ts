/** Read the recorded tool executions of the current conversation. */

import { tool } from "@anthropic-ai/claude-agent-sdk";

import type { ToolHistory } from "../tool-history.js";
import { textResult } from "./result.js";

/** The model-facing name; hooks.ts leaves calls to it out of the history. */
export const HISTORY_TOOL_NAME = "get_tool_history";

/**
 * The model calls this tool with {}: it never passes a conversation ID. The
 * handler is bound to the selected conversation's history when the tool server
 * is created, because an in-process tool handler is not told which session
 * called it.
 */
export function createToolHistoryTool(history: ToolHistory) {
  return tool(
    HISTORY_TOOL_NAME,
    `Read retained recent tool call results in the current conversation.

Use when the user asks which tools ran, their arguments, results, or timestamps.
Returns a JSON list, ordered oldest to newest; an empty list means no records.
Records come from the current conversation, including records saved before a restart.
Rejected requests are included; their result states that execution was declined.
This read-only lookup excludes its own calls and never executes recorded calls.
Tools requested together with this lookup may not be recorded yet.
Call this tool in a later step to include those executions.`,
    {},
    () => {
      console.log("Tool: Reading recent tool history.");
      // A storage failure rejects the promise; the tool wrapper stops the turn.
      return new Promise((resolve) => resolve(textResult(JSON.stringify(history.load(), null, 2))));
    },
  );
}
