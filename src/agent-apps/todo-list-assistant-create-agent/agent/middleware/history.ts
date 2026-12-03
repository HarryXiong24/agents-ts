/** Collect completed and declined tool requests into conversation history. */

import { AIMessage, HumanMessage, ToolMessage, type ToolCall } from "@langchain/core/messages";
import { createMiddleware } from "langchain";

import { HistoryState, type AgentStateValue, type ToolCallRecord } from "../state.js";

/** The current local time as ISO 8601 with the UTC offset. */
export function localTimestamp(now: Date = new Date()): string {
  const pad = (value: number, width = 2) => String(Math.abs(value)).padStart(width, "0");
  const offset = -now.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  return (
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}` +
    `T${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}` +
    `.${pad(now.getMilliseconds(), 3)}${sign}${pad(Math.trunc(offset / 60))}:${pad(offset % 60)}`
  );
}

/** The State fields history collection reads. */
type HistoryInput = Pick<AgentStateValue, "messages" | "recorded_tool_call_ids">;

/** Record tool results of the current user turn that are not recorded yet. */
export function collectHistory(state: HistoryInput) {
  const messages = state.messages;
  const start = messages.findLastIndex((item) => HumanMessage.isInstance(item));
  const current = start >= 0 ? messages.slice(start) : messages;
  const calls = new Map<string, ToolCall>();
  for (const item of current) {
    if (AIMessage.isInstance(item)) {
      for (const call of item.tool_calls ?? []) {
        calls.set(call.id ?? "", call);
      }
    }
  }
  const previous = state.recorded_tool_call_ids ?? [];
  const seen = [...previous];
  const records: ToolCallRecord[] = [];
  for (const item of current) {
    if (!ToolMessage.isInstance(item) || seen.includes(item.tool_call_id)) {
      continue;
    }
    const call = calls.get(item.tool_call_id);
    if (call === undefined) {
      continue;
    }
    seen.push(item.tool_call_id);
    if (call.name === "get_tool_history") {
      continue;
    }
    records.push({
      tool_name: call.name,
      tool_args: { ...call.args },
      result: item.text,
      timestamp: localTimestamp(),
    });
  }
  if (seen.length === previous.length) {
    return undefined;
  }
  return { recorded_tool_call_ids: seen, tool_history: records };
}

/** Observe completed messages, including built-in approval rejections. */
export function historyMiddleware() {
  return createMiddleware({
    name: "HistoryMiddleware",
    stateSchema: HistoryState,
    // Run before summarization can remove the source tool messages.
    beforeModel: (state) => collectHistory(state),
    // Also cover return-direct tools, budget exits and jumps that skip beforeModel.
    afterAgent: (state) => collectHistory(state),
  });
}
