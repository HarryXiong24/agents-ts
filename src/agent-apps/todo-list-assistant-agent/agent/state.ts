/** Conversation state persisted independently for each thread. */

import { MessagesValue, ReducedValue, StateSchema } from "@langchain/langgraph";
import { z } from "zod";

import { AGENT_CONFIG } from "../config/index.js";

/** Describe a completed tool request, including a request rejected by a human. */
export const ToolCallRecord = z.object({
  tool_name: z.string(),
  // Tool argument names are strings; values may have different JSON-compatible types.
  tool_args: z.record(z.string(), z.unknown()),
  // Store the actual tool output as text, including errors when execution fails.
  result: z.string(),
  // Create the timestamp when recording the call, rather than during merging.
  timestamp: z.string(),
});
export type ToolCallRecord = z.infer<typeof ToolCallRecord>;

/** Merge existing and incoming records, retaining the configured recent entries. */
export function addToolHistory(
  old: ToolCallRecord[],
  incoming: ToolCallRecord[],
): ToolCallRecord[] {
  // LangGraph passes this field's old value and the node's update, not the full state.
  // Spreading creates a new array without modifying either input array.
  // All graph executions in this process share the same Agent configuration.
  return [...old, ...incoming].slice(-AGENT_CONFIG.toolHistoryLimit);
}

/** Move reloaded skills to the end and keep only the most recent ones. */
export function addActiveSkills(old: string[], incoming: string[]): string[] {
  const merged = [...old.filter((name) => !incoming.includes(name)), ...new Set(incoming)];
  const limit = AGENT_CONFIG.maxActiveSkills;
  return limit > 0 ? merged.slice(-limit) : [];
}

/**
 * Conversation data, latest draft, and completed per-turn model/tool usage.
 *
 * Fields without a reducer are replaced by the value a node returns. ReducedValue
 * fields pass their old value and a node's update to the reducer instead; a node
 * returns only `{ tool_history: newRecords }` and LangGraph merges the rest.
 * Field names stay snake_case because they are saved checkpoint data.
 */
export const AgentState = new StateSchema({
  // MessagesValue supplies the message list and its add-messages reducer:
  // new IDs append, matching IDs replace, and RemoveMessage deletes.
  messages: MessagesValue,

  // The summary may be absent before compression; read it with `state.summary ?? ""`.
  summary: z.string().optional(),

  // Declaring this field does not create records; a node must produce the updates.
  tool_history: new ReducedValue(
    z.array(ToolCallRecord).default(() => []),
    {
      inputSchema: z.array(ToolCallRecord),
      reducer: addToolHistory,
    },
  ),

  // Replace rather than append: this is a proposal, not the saved todo database.
  // Store plain JSON data instead of a model/client object in checkpoints.
  // A new draft request clears the previous proposal before generation starts.
  todo_draft: z.record(z.string(), z.unknown()).nullable().optional(),

  // Plain replacement fields, not reducers. New console input supplies zero;
  // graph nodes return the new total after completing their work.
  // Approval and failure resumes omit these fields, keeping checkpointed totals.
  model_calls_this_turn: z.number().optional(),
  tool_calls_this_turn: z.number().optional(),

  // Persist names only. The model node gets current instructions from its registry.
  active_skills: new ReducedValue(
    z.array(z.string()).default(() => []),
    {
      inputSchema: z.array(z.string()),
      reducer: addActiveSkills,
    },
  ),
});

/** The full State a node receives. */
export type AgentStateValue = typeof AgentState.State;
/** A partial update a node may return. */
export type AgentStateUpdate = typeof AgentState.Update;
