/** Application fields added to the state managed by createAgent. */

import type { BaseMessage } from "@langchain/core/messages";
import { ReducedValue, StateSchema } from "@langchain/langgraph";
import { z } from "zod";

import { AGENT_CONFIG } from "../config/index.js";

/** A completed or declined request retained for history queries. */
export const ToolCallRecord = z.object({
  tool_name: z.string(),
  tool_args: z.record(z.string(), z.unknown()),
  result: z.string(),
  timestamp: z.string(),
});
export type ToolCallRecord = z.infer<typeof ToolCallRecord>;

/**
 * Merge only newly observed records and retain recent history.
 *
 * With middleware configured, createAgent's invoke() submits the saved State
 * together with the new input, so this reducer also receives records it already
 * holds. Each record carries a millisecond timestamp; an exact repeat is such a
 * resubmission and is skipped.
 */
export function addToolHistory(
  old: ToolCallRecord[],
  incoming: ToolCallRecord[],
): ToolCallRecord[] {
  const known = new Set(old.map((record) => JSON.stringify(record)));
  const fresh = incoming.filter((record) => !known.has(JSON.stringify(record)));
  return [...old, ...fresh].slice(-AGENT_CONFIG.toolHistoryLimit);
}

/** Move reloaded skills to the end and keep only the most recent ones. */
export function addActiveSkills(old: string[], incoming: string[]): string[] {
  const merged = [...old.filter((name) => !incoming.includes(name)), ...new Set(incoming)];
  const limit = AGENT_CONFIG.maxActiveSkills;
  return limit > 0 ? merged.slice(-limit) : [];
}

// Each channel is defined once and shared by the schemas below.
const todoDraft = z.record(z.string(), z.unknown()).nullable().optional();
// Internal handoff from the return-direct draft tool to its presentation hook.
const draftReply = z.string().nullable().optional();
const toolHistory = new ReducedValue(
  z.array(ToolCallRecord).default(() => []),
  {
    reducer: addToolHistory,
  },
);
// Deduplicate tool results across beforeModel and afterAgent hooks.
const recordedToolCallIds = z.array(z.string()).optional();
const modelCalls = z.number().optional();
// Count admitted requests before approval, rather than completed batches.
const toolCalls = z.number().optional();
// Names only; instructions come from the startup registry on each model call.
const activeSkills = new ReducedValue(
  z.array(z.string()).default(() => []),
  {
    reducer: addActiveSkills,
  },
);

/**
 * Proposal, history, skills and checkpointed per-user-turn usage. createAgent
 * adds `messages` and its own internal fields. Names stay snake_case because
 * they are saved checkpoint data.
 */
export const AgentState = new StateSchema({
  todo_draft: todoDraft,
  draft_reply: draftReply,
  tool_history: toolHistory,
  recorded_tool_call_ids: recordedToolCallIds,
  model_calls_this_turn: modelCalls,
  tool_calls_this_turn: toolCalls,
  active_skills: activeSkills,
});

/*
 * Per-middleware schemas. A LangChain JS hook node returns its input values for
 * every field its middleware declares, merged with the hook's result. Declaring
 * a reducer field that a hook does not return would append the whole current
 * list again, so each middleware declares only the fields it reads or writes.
 */
export const TurnControlState = new StateSchema({
  todo_draft: todoDraft,
  draft_reply: draftReply,
  model_calls_this_turn: modelCalls,
  tool_calls_this_turn: toolCalls,
});
export const HistoryState = new StateSchema({
  tool_history: toolHistory,
  recorded_tool_call_ids: recordedToolCallIds,
});
export const ContextState = new StateSchema({ todo_draft: todoDraft });
export const SkillsState = new StateSchema({ active_skills: activeSkills });
export const DraftPresentationState = new StateSchema({ draft_reply: draftReply });

/** The full State tools and hooks read, including the agent's messages. */
export type AgentStateValue = typeof AgentState.State & { messages: BaseMessage[] };
