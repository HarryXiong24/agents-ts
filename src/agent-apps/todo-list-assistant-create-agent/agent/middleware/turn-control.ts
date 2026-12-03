/** Enforce persistent per-turn quotas and one tool request per model response. */

import { AIMessage, ToolMessage } from "@langchain/core/messages";
import { createMiddleware } from "langchain";

import type { AgentConfig } from "../../config/index.js";
import { TurnControlState } from "../state.js";

/**
 * Marks the code-generated limit reply, which is not a completed model call.
 * createAgent overwrites AIMessage.name with the agent name, so the marker lives
 * in additional_kwargs.
 */
export const LIMIT_NOTICE_KEY = "turn_limit_notice";

/**
 * Keep persistent user-turn budgets and admit one tool per model step.
 *
 * The model-call check runs in wrapModelCall, around every model request. A
 * beforeModel hook would miss some calls in LangChain JS: `jumpTo: "model"`
 * (used below and by the built-in approval rejection) goes straight to the
 * model node and skips beforeModel hooks.
 */
export function turnControlMiddleware(settings: AgentConfig) {
  return createMiddleware({
    name: "TurnControlMiddleware",
    stateSchema: TurnControlState,

    wrapModelCall: (request, handler) => {
      const used = request.state.model_calls_this_turn ?? 0;
      if (used >= settings.maxModelCallsPerTurn) {
        // Answer without calling the provider. A reply without tool calls ends the loop.
        return new AIMessage({
          content:
            "This turn reached the model-call limit. Completed work was kept. " +
            "Send a new message to continue.",
          additional_kwargs: { [LIMIT_NOTICE_KEY]: true },
        });
      }
      return handler(request);
    },

    afterModel: {
      canJumpTo: ["model", "end"],
      hook: (state) => {
        const message = state.messages.at(-1);
        if (message === undefined || !AIMessage.isInstance(message)) {
          throw new TypeError("The model must return an AIMessage.");
        }
        if (message.additional_kwargs?.[LIMIT_NOTICE_KEY] === true) {
          return undefined;
        }
        const used = state.tool_calls_this_turn ?? 0;
        const calls = message.tool_calls ?? [];
        const modelCalls = (state.model_calls_this_turn ?? 0) + 1;
        if (calls.length === 0) {
          return { model_calls_this_turn: modelCalls };
        }
        // Clear before approval or generation, including failed replacements.
        const draftReset = calls.some((call) => call.name === "generate_todo_draft")
          ? { todo_draft: null, draft_reply: null }
          : {};
        const overLimit = used + calls.length > settings.maxToolCallsPerTurn;
        if (overLimit || calls.length > 1) {
          const reason = overLimit
            ? "This batch exceeds the remaining tool-call budget."
            : "Call exactly one tool per model step; this entire batch was declined.";
          const replies = calls.map(
            (call) =>
              new ToolMessage({
                content: `${reason} No tools in this batch were executed.`,
                tool_call_id: call.id ?? "",
                name: call.name,
                status: "error",
              }),
          );
          if (overLimit) {
            return {
              ...draftReset,
              model_calls_this_turn: modelCalls,
              messages: [...replies, new AIMessage(`${reason} Send a new message to continue.`)],
              jumpTo: "end",
            };
          }
          return {
            ...draftReset,
            model_calls_this_turn: modelCalls,
            tool_calls_this_turn: used + calls.length,
            messages: replies,
            jumpTo: "model",
          };
        }
        // Reserve before built-in HITL. A rejected approval still uses one slot;
        // restoring its checkpoint does not rerun this completed afterModel hook.
        return { ...draftReset, model_calls_this_turn: modelCalls, tool_calls_this_turn: used + 1 };
      },
    },
  });
}
