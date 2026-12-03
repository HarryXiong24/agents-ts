/** Generate structured candidate todos, check requirements, and present one draft. */

import { AIMessage, HumanMessage, SystemMessage, ToolMessage } from "@langchain/core/messages";
import { z } from "zod";

import type { ChatModel } from "../model.js";
import { DRAFT_PROMPT } from "../prompts.js";
import { TodoDraft, TodoDraftRequest } from "../schemas.js";
import type { AgentStateUpdate, AgentStateValue } from "../state.js";

/** A rejected candidate; the node turns it into a reply instead of a crash. */
export class DraftValidationError extends Error {
  override name = "DraftValidationError";
}

/** Check user requirements after zod has checked each record's structure. */
export function validateDraft(draft: TodoDraft, request: TodoDraftRequest): void {
  const names = draft.todos.map((todo) => todo.project);
  const requested = new Set(request.projects);
  if (
    names.length !== request.projects.length ||
    new Set(names).size !== requested.size ||
    names.some((name) => !requested.has(name))
  ) {
    throw new DraftValidationError("The draft must contain each requested task exactly once.");
  }
  if (draft.todos.some((todo) => todo.date !== request.date)) {
    throw new DraftValidationError("Every todo must use the requested date.");
  }
  const total = draft.todos.reduce((sum, todo) => sum + todo.minutes, 0);
  if (total > request.max_minutes) {
    throw new DraftValidationError(
      `The draft totals ${total} minutes, exceeding the ${request.max_minutes}-minute budget.`,
    );
  }
}

/** The JSON Schema text sent with the draft prompt. */
export const DRAFT_JSON_SCHEMA = JSON.stringify(z.toJSONSchema(TodoDraft));

/**
 * Ask for one JSON object and validate it locally. JSON mode asks the provider
 * for a JSON object; the prompt supplies its schema and zod checks the result.
 * Native strict-schema support is not required, and ordinary chat never uses it.
 */
export async function generateDraft(
  model: ChatModel,
  request: TodoDraftRequest,
): Promise<TodoDraft> {
  const jsonModel = model.withConfig({ response_format: { type: "json_object" } });
  const raw = await jsonModel.invoke([
    new SystemMessage(`${DRAFT_PROMPT}\n\nJSON Schema:\n${DRAFT_JSON_SCHEMA}`),
    new HumanMessage(JSON.stringify(request)),
  ]);
  const finishReason = raw.response_metadata?.finish_reason;
  if (
    !AIMessage.isInstance(raw) ||
    (raw.tool_calls?.length ?? 0) > 0 ||
    (raw.invalid_tool_calls?.length ?? 0) > 0 ||
    ["length", "max_tokens", "content_filter"].includes(String(finishReason))
  ) {
    throw new DraftValidationError("The draft model returned an incomplete response.");
  }
  let data: unknown;
  try {
    data = JSON.parse(raw.text);
  } catch {
    throw new DraftValidationError("The model output did not match the TodoDraft schema.");
  }
  const parsed = TodoDraft.safeParse(data);
  if (!parsed.success) {
    throw new DraftValidationError(z.prettifyError(parsed.error));
  }
  validateDraft(parsed.data, request);
  return parsed.data;
}

/** Bind the base model; structured generation is used only for draft requests. */
export class DraftNode {
  constructor(private readonly baseModel: ChatModel) {}

  /** Return a checked proposal and one display message without writing todos. */
  draft = async (state: AgentStateValue): Promise<AgentStateUpdate> => {
    const message = state.messages.at(-1);
    if (
      message === undefined ||
      !ToolMessage.isInstance(message) ||
      message.name !== "generate_todo_draft" ||
      message.status !== "success"
    ) {
      throw new TypeError("Draft generation requires an accepted draft request.");
    }
    const request = TodoDraftRequest.parse(message.artifact);
    let candidate: TodoDraft;
    try {
      candidate = await generateDraft(this.baseModel, request);
    } catch (error) {
      if (!(error instanceof DraftValidationError)) {
        // Provider and program errors propagate to the console.
        throw error;
      }
      // No automatic retry or partial proposal: failed candidates cannot
      // replace the cleared draft or be presented as approved records.
      return {
        todo_draft: null,
        messages: [
          new AIMessage(
            "Could not create a valid draft. " +
              `Draft generation did not save any todos. Details: ${error.message}`,
          ),
        ],
      };
    }

    const total = candidate.todos.reduce((sum, todo) => sum + todo.minutes, 0);
    const lines = [
      `Todo draft for ${request.date}:`,
      ...candidate.todos.map((todo) => `- ${todo.project}: ${todo.minutes} minutes`),
      `Total: ${total} / ${request.max_minutes} minutes.`,
      "Not saved. Ask to save this draft if you want to keep it.",
    ];
    // Internal structured data does not become an extra conversational message.
    // The console prints only this one AIMessage; no second LLM rephrases it.
    return { todo_draft: candidate, messages: [new AIMessage(lines.join("\n"))] };
  };
}
