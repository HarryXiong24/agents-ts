/** Validate a draft request and pass its constraints to the graph's draft node. */

import { tool } from "@langchain/core/tools";

import { InputValueError } from "../errors.js";
import { TodoDraftRequest } from "../schemas.js";

/**
 * content_and_artifact: the model reads the content string, while the artifact
 * (the validated request) stays on the ToolMessage for the draft node to read.
 */
export const generateTodoDraft = tool(
  (input): [string, TodoDraftRequest] => {
    // The tool schema already validated the input; parse again for the typed value.
    const request = TodoDraftRequest.parse(input);
    if (request.projects.length > request.max_minutes) {
      throw new InputValueError("The budget must allow at least one minute per task.");
    }
    return [
      "Draft request accepted. The draft node will generate and validate it. This request does not save any todos.",
      request,
    ];
  },
  {
    name: "generate_todo_draft",
    description: `Request an unsaved arrangement for named tasks on one date within a time budget.

Use when the user wants proposed durations or an arrangement draft, not saving.
Preserve explicit task names, date and total time limit from the user's requirements.
A loaded planning skill may derive session names from a broad user goal.
Ask for any missing date or budget. Resolve relative dates with the time tool first.
max_minutes is the total budget for this draft, from 1 to 1440 minutes.
Call this tool alone in its batch. The graph's draft node generates and checks
the proposal next, then ends the turn with one displayed draft. Nothing is saved
to the todo database. A later explicit save request can use save_todo.`,
    schema: TodoDraftRequest,
    responseFormat: "content_and_artifact",
  },
);
