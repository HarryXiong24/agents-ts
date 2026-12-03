/** Present the return-direct draft's final reply once the agent loop finishes. */

import { AIMessage, ToolMessage } from "@langchain/core/messages";
import { createMiddleware } from "langchain";

import { DraftPresentationState } from "../state.js";

/** Present a return-direct draft once, with no second model paraphrase. */
export function draftPresentationMiddleware() {
  return createMiddleware({
    name: "DraftPresentationMiddleware",
    stateSchema: DraftPresentationState,
    afterAgent: (state) => {
      const last = state.messages.at(-1);
      if (
        last !== undefined &&
        ToolMessage.isInstance(last) &&
        last.name === "generate_todo_draft"
      ) {
        const reply = state.draft_reply || `Could not create a draft. ${last.text}`;
        return { messages: [new AIMessage(reply)], draft_reply: null };
      }
      return undefined;
    },
  });
}
