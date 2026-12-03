/** Validate todo records and the structured output of draft generation. */

import { z } from "zod";

/** True for a real calendar date written exactly as YYYY-MM-DD. */
export function isCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) {
    return false;
  }
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const parsed = new Date(Date.UTC(year, month - 1, day));
  // Date.UTC rolls 2026-02-30 over to March; a round trip rejects such dates.
  return (
    year >= 1 &&
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

/** Describe one proposed todo with the same three fields as a saved record. */
export const TodoView = z.strictObject({
  project: z
    .string()
    .min(1)
    .refine((value) => value.trim().length > 0, "The todo name must not be blank.")
    .describe("The todo name."),
  minutes: z.int().min(1).max(1440).describe("Estimated duration in minutes."),
  date: z
    .string()
    .refine(isCalendarDate, "The scheduled date must use YYYY-MM-DD format.")
    .describe("The scheduled date in YYYY-MM-DD format."),
});
export type TodoView = z.infer<typeof TodoView>;

/** Keep user-specified constraints separate from the model's proposed durations. */
export const TodoDraftRequest = z.strictObject({
  projects: z
    .array(z.string())
    .min(1)
    .superRefine((values, ctx) => {
      if (values.some((name) => !name.trim() || name !== name.trim())) {
        ctx.addIssue({
          code: "custom",
          message: "Task names must be nonblank without surrounding spaces.",
        });
      }
      if (new Set(values).size !== values.length) {
        ctx.addIssue({ code: "custom", message: "Task names must be distinct." });
      }
    })
    .describe("Distinct task names copied from the user request."),
  date: z
    .string()
    .refine(isCalendarDate, "The requested date must use YYYY-MM-DD format.")
    .describe("The user-requested date in YYYY-MM-DD format."),
  max_minutes: z
    .int()
    .min(1)
    .max(1440)
    .describe("The user-requested total time budget in minutes."),
});
export type TodoDraftRequest = z.infer<typeof TodoDraftRequest>;

/** Model-generated candidate todos; validation does not save any records. */
export const TodoDraft = z.strictObject({
  todos: z.array(TodoView).min(1).describe("Propose exactly one todo per requested task."),
});
export type TodoDraft = z.infer<typeof TodoDraft>;
