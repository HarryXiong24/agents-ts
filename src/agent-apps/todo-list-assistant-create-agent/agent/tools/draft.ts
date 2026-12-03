/** Generate, validate, and return unsaved proposals through the draft tool. */

import { AIMessage, HumanMessage, SystemMessage, ToolMessage } from "@langchain/core/messages";
import { tool, type ToolRuntime } from "@langchain/core/tools";
import { Command } from "@langchain/langgraph";
import { z } from "zod";

import { InputValueError } from "../errors.js";
import type { ChatModel } from "../model.js";
import { DRAFT_PROMPT } from "../prompts.js";
import { TodoDraft, TodoDraftRequest } from "../schemas.js";
import type { AgentStateValue } from "../state.js";

/** A rejected candidate; the generator turns it into a reply instead of a crash. */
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

/** Bind the base model; structured generation is used only for draft requests. */
export class DraftGenerator {
  constructor(private readonly model: ChatModel) {}

  /** Generate and validate a proposal; return plain State data and display text. */
  async generate(request: TodoDraftRequest): Promise<[TodoDraft | null, string]> {
    let candidate: TodoDraft;
    try {
      candidate = await this.candidate(request);
    } catch (error) {
      if (!(error instanceof DraftValidationError)) {
        // Provider and program errors propagate to the console.
        throw error;
      }
      // No automatic retry or partial proposal: failed candidates cannot
      // replace the cleared draft or be presented as approved records.
      return [
        null,
        `Could not create a valid draft. Draft generation did not save any todos. Details: ${error.message}`,
      ];
    }
    const total = candidate.todos.reduce((sum, todo) => sum + todo.minutes, 0);
    const lines = [
      `Todo draft for ${request.date}:`,
      ...candidate.todos.map((todo) => `- ${todo.project}: ${todo.minutes} minutes`),
      `Total: ${total} / ${request.max_minutes} minutes.`,
      "Not saved. Ask to save this draft if you want to keep it.",
    ];
    return [candidate, lines.join("\n")];
  }

  /**
   * JSON mode asks the provider for a JSON object. The prompt supplies its
   * schema and zod validates it locally. Native strict-schema support is not
   * required, and ordinary chat never uses this option.
   */
  private async candidate(request: TodoDraftRequest): Promise<TodoDraft> {
    const jsonModel = this.model.withConfig({ response_format: { type: "json_object" } });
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
}

/** Bind the base model and return the graph-aware draft tool. */
export function createDraftTool(model: ChatModel) {
  const generator = new DraftGenerator(model);

  return tool(
    async ({ projects, date, max_minutes }, runtime: ToolRuntime<AgentStateValue>) => {
      const parsed = TodoDraftRequest.safeParse({ projects, date, max_minutes });
      if (!parsed.success) {
        throw new InputValueError(z.prettifyError(parsed.error));
      }
      const request = parsed.data;
      if (projects.length > max_minutes) {
        throw new InputValueError("The budget must allow at least one minute per task.");
      }
      const [candidate, reply] = await generator.generate(request);
      // ToolRuntime supplies the call ID. Command updates State while completing
      // this exact tool request; returnDirect skips a second conversational LLM.
      // LangChain JS applies returnDirect only to non-error results, so a rejected
      // candidate also completes the call; todo_draft null marks the failure.
      return new Command({
        update: {
          todo_draft: candidate,
          draft_reply: reply,
          messages: [
            new ToolMessage({
              content: candidate ? JSON.stringify(candidate) : reply,
              tool_call_id: runtime.toolCallId,
              name: "generate_todo_draft",
              status: "success",
            }),
          ],
        },
      });
    },
    {
      name: "generate_todo_draft",
      description: `Propose an unsaved arrangement for named tasks on one date within a budget.

Copy distinct task names, date and total minutes from the user's request.
Ask for missing requirements. Resolve relative dates with the time tool first.
Budget is 1 to 1440 minutes and must allow one minute per task.
Call this tool alone. It generates and checks a draft, ends the turn with
one displayed proposal, and never writes todos. A later explicit request
may use save_todo to save each proposed record.`,
      schema: z.object({ projects: z.array(z.string()), date: z.string(), max_minutes: z.int() }),
      returnDirect: true,
    },
  );
}
