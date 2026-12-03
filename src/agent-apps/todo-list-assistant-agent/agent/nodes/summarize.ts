/** Implement the summarize node, preserving recent tool exchanges during compression. */

import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import {
  AIMessage,
  HumanMessage,
  RemoveMessage,
  SystemMessage,
  ToolMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import { countTokensApproximately } from "langchain";

import type { AgentConfig } from "../../config/index.js";
import { SUMMARY_PROMPT } from "../prompts.js";
import type { AgentStateUpdate, AgentStateValue } from "../state.js";

/** An invalid summary must not replace the original conversation messages. */
export class SummaryError extends Error {
  override name = "SummaryError";
}

/** Keep the base model and shared settings separate from conversation State. */
export class SummarizeNode {
  constructor(
    private readonly baseModel: BaseChatModel,
    private readonly agentConfig: AgentConfig,
  ) {}

  /** Check whether older conversation turns should be compressed. */
  summarize = (state: AgentStateValue): Promise<AgentStateUpdate> =>
    summarizeConversation(state, this.baseModel, this.agentConfig);
}

/** Estimate history only; exclude system instructions, todo data, and schemas. */
export function estimateHistoryTokens(messages: BaseMessage[], summary = ""): number {
  const history = summary ? [new SystemMessage(summary), ...messages] : messages;
  return countTokensApproximately(history);
}

/** Select a prefix of completed turns; never split tool requests and results. */
export function olderMessagesToSummarize(
  messages: BaseMessage[],
  summaryKeepTurns: number,
): BaseMessage[] {
  const last = messages.at(-1);
  if (last === undefined || !HumanMessage.isInstance(last)) {
    return [];
  }
  const starts = messages.flatMap((message, index) =>
    HumanMessage.isInstance(message) ? [index] : [],
  );
  // The final HumanMessage starts the current, unfinished turn.
  if (starts.length <= summaryKeepTurns + 1) {
    return [];
  }
  const older = messages.slice(0, starts.at(-(summaryKeepTurns + 1)));
  const lastOlder = older.at(-1);
  if (
    lastOlder === undefined ||
    !AIMessage.isInstance(lastOlder) ||
    (lastOlder.tool_calls?.length ?? 0) > 0
  ) {
    return [];
  }

  const pending = new Set<string>();
  for (const message of older) {
    if (AIMessage.isInstance(message)) {
      if (pending.size > 0 || (message.invalid_tool_calls?.length ?? 0) > 0) {
        return [];
      }
      for (const call of message.tool_calls ?? []) {
        if (!call.id || pending.has(call.id)) {
          return [];
        }
        pending.add(call.id);
      }
    } else if (ToolMessage.isInstance(message)) {
      if (!pending.has(message.tool_call_id)) {
        return [];
      }
      pending.delete(message.tool_call_id);
    } else if (HumanMessage.isInstance(message) && pending.size > 0) {
      return [];
    }
  }
  return pending.size > 0 ? [] : older;
}

/** Return an atomic summary/message update only after successful generation. */
export async function summarizeConversation(
  state: AgentStateValue,
  model: BaseChatModel,
  config: AgentConfig,
): Promise<AgentStateUpdate> {
  const messages = state.messages;
  const previousSummary = state.summary ?? "";
  if (estimateHistoryTokens(messages, previousSummary) < config.summaryTriggerTokens) {
    return {};
  }
  const older = olderMessagesToSummarize(messages, config.summaryKeepTurns);
  if (older.length === 0) {
    return {};
  }
  if (older.some((message) => message.id === undefined)) {
    throw new SummaryError("Cannot summarize messages without persistent IDs.");
  }

  // Serialize tool exchanges as data rather than sending executable tool messages
  // to the summarizer. No tool binding or live todo database is used here.
  const transcript = older.map((message) => {
    const entry: Record<string, unknown> = {
      role: message.getType(),
      content: message.content,
    };
    if (AIMessage.isInstance(message) && (message.tool_calls?.length ?? 0) > 0) {
      entry.tool_calls = message.tool_calls;
    }
    if (ToolMessage.isInstance(message)) {
      entry.tool_call_id = message.tool_call_id;
      entry.status = message.status;
    }
    return entry;
  });
  const payload = JSON.stringify({
    previous_summary: previousSummary,
    older_messages: transcript,
  });
  const response = await model.invoke([
    new SystemMessage(SUMMARY_PROMPT),
    new HumanMessage(payload),
  ]);
  if (
    !AIMessage.isInstance(response) ||
    (response.tool_calls?.length ?? 0) > 0 ||
    (response.invalid_tool_calls?.length ?? 0) > 0
  ) {
    throw new SummaryError("The summary model must return plain text without tool calls.");
  }
  const finishReason = response.response_metadata?.finish_reason;
  if (finishReason === "length" || finishReason === "max_tokens") {
    throw new SummaryError("Summary generation was truncated. Original messages were kept.");
  }
  const summary = response.text.trim();
  if (!summary) {
    throw new SummaryError("The summary model returned empty text.");
  }
  if (estimateHistoryTokens([], summary) >= estimateHistoryTokens(older, previousSummary)) {
    // A long current/recent turn can trigger this check even when the older
    // prefix is tiny. Keep the old state and continue answering instead of
    // leaving the conversation stuck retrying an unhelpful summary.
    return {};
  }

  // The messages reducer applies these removals to the current state. Older
  // checkpoints are retained; this is context compression, not file compaction.
  const removals = older.map((message) => new RemoveMessage({ id: message.id! }));
  return { summary, messages: removals };
}
