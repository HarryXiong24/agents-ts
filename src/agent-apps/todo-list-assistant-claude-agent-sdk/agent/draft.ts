/**
 * Generate a structured todo draft, check it, and format the one reply that
 * shows it.
 *
 * Generation is a separate, one-shot Claude Code query with `outputFormat`.
 * Claude Code then offers the model a StructuredOutput tool whose input schema
 * is the JSON Schema below, checks the model's call against it and returns the
 * object as the result's `structured_output`. Ordinary chat never uses this
 * query. The object is then checked again locally (todoDraftSchema), and the
 * user's requirements are checked by validateDraft(). Nothing here writes todos.
 */

import { query, type Options, type SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

import { DRAFT_PROMPT } from "./prompts.js";
import {
  todoDraftSchema,
  validateDraft,
  type TodoDraft,
  type TodoDraftRequest,
} from "./schemas.js";

/** Run the draft model once and return its structured output, not yet checked. */
export type GenerateDraft = (request: TodoDraftRequest) => Promise<unknown>;

/** Generation produced no usable output: a failed model request or an invalid output. */
export class DraftGenerationError extends Error {
  override name = "DraftGenerationError";
}

/** The draft's JSON Schema, in the draft-07 dialect Claude Code uses for tool schemas. */
const TODO_DRAFT_JSON_SCHEMA = z.toJSONSchema(todoDraftSchema, { target: "draft-7" });

/**
 * As in Python, the prompt also carries the schema, and the request's
 * constraints are the user message, as JSON data.
 */
const DRAFT_SYSTEM_PROMPT = `${DRAFT_PROMPT}\n\nJSON Schema:\n${JSON.stringify(TODO_DRAFT_JSON_SCHEMA)}`;

/**
 * A generator that runs one Claude Code query per draft. `options` supplies the
 * model, the bridge and the isolation settings (runtime.ts draftOptions());
 * this adds the draft prompt and the output schema.
 */
export function claudeDraftGenerator(options: Options): GenerateDraft {
  return async (request) => {
    let result: SDKResultMessage | undefined;
    try {
      for await (const message of query({
        prompt: JSON.stringify(request),
        options: {
          ...options,
          systemPrompt: DRAFT_SYSTEM_PROMPT,
          outputFormat: { type: "json_schema", schema: TODO_DRAFT_JSON_SCHEMA },
        },
      })) {
        if (message.type === "result") {
          result = message;
        }
      }
    } catch (error) {
      // The SDK also throws after an error result; the result itself says more.
      if (result === undefined) {
        throw new DraftGenerationError(
          `The draft model request failed: ${(error as Error).message}`,
        );
      }
    }
    if (result === undefined) {
      throw new DraftGenerationError("The draft model returned no result.");
    }
    if (result.subtype === "success") {
      if (result.is_error) {
        throw new DraftGenerationError(`The draft model request failed: ${result.result}`);
      }
      return result.structured_output;
    }
    if (result.subtype === "error_max_structured_output_retries") {
      // No valid StructuredOutput call: plain text, a schema mismatch or a cut-off call.
      throw new DraftGenerationError(
        `The model output did not match the TodoDraft schema. ${result.errors.join(" ")}`.trim(),
      );
    }
    throw new DraftGenerationError(`The draft model request ended with ${result.subtype}.`);
  };
}

/** A checked draft and its display text, or only an explanation when there is no valid draft. */
export interface DraftOutcome {
  readonly draft: TodoDraft | null;
  readonly text: string;
}

/**
 * Generate, check and format a draft. A failure gives an explanation and no
 * draft: there is no repair retry and no partial proposal.
 */
export async function createDraft(
  request: TodoDraftRequest,
  generate: GenerateDraft,
): Promise<DraftOutcome> {
  let draft: TodoDraft;
  try {
    const parsed = todoDraftSchema.safeParse(await generate(request));
    if (!parsed.success) {
      const issues = parsed.error.issues.map((issue) =>
        issue.path.length > 0 ? `${issue.path.join(".")}: ${issue.message}` : issue.message,
      );
      throw new DraftGenerationError(
        `The model output did not match the TodoDraft schema. ${issues.join("; ")}`,
      );
    }
    draft = parsed.data;
    validateDraft(draft, request);
  } catch (error) {
    if (!(error instanceof Error)) {
      throw error;
    }
    return {
      draft: null,
      text: `Could not create a valid draft. Draft generation did not save any todos. Details: ${error.message}`,
    };
  }
  const total = draft.todos.reduce((sum, todo) => sum + todo.minutes, 0);
  const lines = [
    `Todo draft for ${request.date}:`,
    ...draft.todos.map((todo) => `- ${todo.project}: ${todo.minutes} minutes`),
    `Total: ${total} / ${request.max_minutes} minutes.`,
    "Not saved. Ask to save this draft if you want to keep it.",
  ];
  return { draft, text: lines.join("\n") };
}
