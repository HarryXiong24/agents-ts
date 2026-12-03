/** Read the retained tool history from graph-injected runtime state. */

import { tool, type ToolRuntime } from "@langchain/core/tools";
import { z } from "zod";

import type { AgentStateValue } from "../state.js";

/**
 * The model requests this tool with {}: the second argument is not part of its
 * input schema. When the tools node executes a call, it builds a ToolRuntime and
 * passes it as that argument; the model and console user never supply it.
 * ToolRuntime<AgentStateValue> describes the shape of runtime.state. runtime.state
 * holds this conversation's current messages, summary and history, restored by
 * thread_id before tools read it. Tools in the same batch see state from before
 * that batch's updates are merged. A standalone tool.invoke({}) has no State.
 */
export const getToolHistory = tool(
  (_input, runtime: ToolRuntime<AgentStateValue>) => {
    console.log("Tool: Reading recent tool history.");
    // Reading state does not change it or open a separate database connection.
    const history = runtime.state?.tool_history ?? [];
    return JSON.stringify(history, null, 2);
  },
  {
    name: "get_tool_history",
    description: `Read retained recent tool call results in the current conversation.

Use when the user asks which tools ran, their arguments, results, or timestamps.
Returns a JSON list, ordered oldest to newest; an empty list means no records.
Records come from the current conversation state, including restored checkpoints.
Rejected requests are included; their result states that execution was declined.
This read-only lookup excludes its own calls and never executes recorded calls.
If other tools run in the same batch, their new records appear only after that
batch completes. Call this tool in a later step to include those executions.`,
    schema: z.object({}),
  },
);
