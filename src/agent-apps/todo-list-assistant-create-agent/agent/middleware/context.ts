/** Refresh the model's system context from current saved todos and the draft. */

import { createMiddleware } from "langchain";

import type { TodoStore } from "../memory.js";
import { buildSystemPrompt } from "../prompts.js";
import { ContextState } from "../state.js";

/** Refresh saved todos and the independent draft for every main model request. */
export function contextMiddleware(store: TodoStore) {
  return createMiddleware({
    name: "ContextMiddleware",
    stateSchema: ContextState,
    wrapModelCall: (request, handler) =>
      handler({
        ...request,
        // Replaces the static system prompt for this request only; it is not saved.
        systemPrompt: buildSystemPrompt(store.loadTodos(), request.state.todo_draft ?? null),
      }),
  });
}
