/** Request an unsaved todo arrangement; the draft is generated, checked and shown at once. */

import { tool } from "@anthropic-ai/claude-agent-sdk";

import { createDraft, type GenerateDraft } from "../draft.js";
import type { TodoDrafts } from "../drafts.js";
import { InputError } from "../errors.js";
import { todoDraftRequestShape } from "../schemas.js";
import { END_TURN, textResult } from "./result.js";

/** The model-facing name; hooks.ts checks that this call is alone in its batch. */
export const DRAFT_TOOL_NAME = "generate_todo_draft";

/**
 * Python's request tool only accepts the constraints and its graph's draft
 * node generates the draft next. Here one handler does both: it validates,
 * generates and checks, stores a valid draft, and returns the one reply with
 * END_TURN, so the draft is shown as generated, not paraphrased. Before it
 * runs, the batch rules have already cleared the older draft. A storage
 * failure is left to the tool wrapper, which stops the turn.
 */
export function createDraftTool(drafts: TodoDrafts, generate: GenerateDraft) {
  return tool(
    DRAFT_TOOL_NAME,
    `Request an unsaved arrangement for named tasks on one date within a time budget.

Use when the user wants proposed durations or an arrangement draft, not saving.
Copy distinct task names, date and total time limit from the user's requirements;
ask if any are missing. Resolve relative dates with the time tool first.
max_minutes is the total budget for this draft, from 1 to 1440 minutes.
Call this tool alone in its batch. The application generates and checks the
proposal next, then ends the turn with one displayed draft. Nothing is saved
to the todo database. A later explicit save request can use save_todo.`,
    todoDraftRequestShape,
    async (request) => {
      if (request.projects.length > request.max_minutes) {
        throw new InputError("The budget must allow at least one minute per task.");
      }
      const outcome = await createDraft(request, generate);
      if (outcome.draft !== null) {
        drafts.save(outcome.draft);
      }
      return { ...textResult(outcome.text), _meta: END_TURN };
    },
  );
}
