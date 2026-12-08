/**
 * Validate the constraints of a draft request and the structured output of
 * draft generation.
 *
 * Two layers check a draft. The schemas below check each value's structure:
 * strict types, no extra fields, nonblank names, real dates and 1–1440 integer
 * minutes. validateDraft() then checks the user's requirements, which a schema
 * cannot express: every requested task exactly once, the requested date and
 * the total budget.
 */

import { z } from "zod";

import { isCalendarDate } from "./memory.js";

const calendarDate = (message: string) => z.string().refine(isCalendarDate, { message });

/** One proposed todo, with the same three fields as a saved record. */
const todoView = z.strictObject({
  project: z
    .string()
    .min(1)
    .refine((value) => value.trim() !== "", { message: "The todo name must not be blank." })
    .describe("The todo name."),
  minutes: z.number().int().min(1).max(1440).describe("Estimated duration in minutes."),
  date: calendarDate("The scheduled date must use YYYY-MM-DD format.").describe(
    "The scheduled date in YYYY-MM-DD format.",
  ),
});

/** The model-generated candidate todos; validating them saves nothing. */
export const todoDraftSchema = z.strictObject({
  todos: z.array(todoView).min(1).describe("Propose exactly one todo per requested task."),
});

export type TodoDraft = z.infer<typeof todoDraftSchema>;

/**
 * The user's constraints as the model copies them into generate_todo_draft,
 * kept separate from the durations the draft model proposes. The tool takes
 * these fields as its arguments, so Claude Code validates them before the
 * handler runs.
 */
export const todoDraftRequestShape = {
  projects: z
    .array(z.string())
    .min(1)
    .superRefine((values, context) => {
      if (values.some((name) => !name.trim() || name !== name.trim())) {
        context.addIssue({
          code: "custom",
          message: "Task names must be nonblank without surrounding spaces.",
        });
      }
      if (new Set(values).size !== values.length) {
        context.addIssue({ code: "custom", message: "Task names must be distinct." });
      }
    })
    .describe("Distinct task names copied from the user request."),
  date: calendarDate("The requested date must use YYYY-MM-DD format.").describe(
    "The user-requested date in YYYY-MM-DD format.",
  ),
  max_minutes: z
    .number()
    .int()
    .min(1)
    .max(1440)
    .describe("The user-requested total time budget in minutes."),
};

export interface TodoDraftRequest {
  readonly projects: string[];
  readonly date: string;
  readonly max_minutes: number;
}

/** Check the user's requirements after the schema has checked each record's structure. */
export function validateDraft(draft: TodoDraft, request: TodoDraftRequest): void {
  const names = draft.todos.map((todo) => todo.project);
  const requested = new Set(request.projects);
  if (
    names.length !== request.projects.length ||
    new Set(names).size !== requested.size ||
    names.some((name) => !requested.has(name))
  ) {
    throw new Error("The draft must contain each requested task exactly once.");
  }
  if (draft.todos.some((todo) => todo.date !== request.date)) {
    throw new Error("Every todo must use the requested date.");
  }
  const total = draft.todos.reduce((sum, todo) => sum + todo.minutes, 0);
  if (total > request.max_minutes) {
    throw new Error(
      `The draft totals ${total} minutes, exceeding the ${request.max_minutes}-minute budget.`,
    );
  }
}
