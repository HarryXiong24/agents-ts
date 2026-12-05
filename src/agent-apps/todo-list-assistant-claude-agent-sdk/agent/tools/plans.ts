/** Save and delete study plans in this application's SQLite database. */

import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

import { formatPlans } from "../prompts.js";
import { PlanInputError, PlanStorageError, deletePlan, loadPlans, savePlan } from "../memory.js";
import { errorResult, textResult } from "./result.js";

/**
 * Report the change, then the whole list as it is now. Claude Code's system
 * prompt is fixed for the session, so the tool result is how the next model
 * request within the same input sees the updated plans.
 */
function withCurrentPlans(database: string, message: string): string {
  return `${message}\n\n${formatPlans(loadPlans(database))}`;
}

/** Input and database errors go back to the model as failed tool results. */
function run(action: () => string) {
  try {
    return Promise.resolve(textResult(action()));
  } catch (error) {
    if (error instanceof PlanInputError || error instanceof PlanStorageError) {
      console.log(`Tool: ${error.message}`);
      return Promise.resolve(errorResult(error.message));
    }
    throw error;
  }
}

/** Both tools write to `database`, the SQLite file chosen by the configuration. */
export function createPlanTools(database: string) {
  const saveStudyPlanTool = tool(
    "save_study_plan",
    `Add or update a study plan across restarts when the user explicitly requests it.

project is what to study, minutes is the planned duration from 1 to 1440, and
date is the study date in YYYY-MM-DD format. All fields are required.
minutes must be an integer.
Example: project="Python", minutes=60, date="2026-10-29".
Ask for missing fields. Resolve relative dates with the time tool and convert hours to minutes.
The same project and date updates minutes; a different project or date adds a plan.
The result confirms the change and lists all saved plans.`,
    {
      project: z.string(),
      minutes: z.number().int(),
      date: z.string(),
    },
    ({ project, minutes, date }) =>
      run(() => {
        const plan = savePlan(database, project, minutes, date);
        const message = `Saved study plan: ${plan.project}, ${plan.minutes} minutes, on ${plan.date}.`;
        console.log(`Tool: ${message}`);
        return withCurrentPlans(database, message);
      }),
  );

  const deleteStudyPlanTool = tool(
    "delete_study_plan",
    `Delete a study plan by project and date only when the user explicitly asks.

project is what to study; date must use YYYY-MM-DD. Minutes are not required.
Example: project="Python", date="2026-10-29".
Ask if the project or date is unclear; resolve relative dates with the time tool.
Delete only the matching plan. If none matches, nothing is deleted.
The result reports what happened and lists all saved plans.`,
    {
      project: z.string(),
      date: z.string(),
    },
    ({ project, date }) =>
      run(() => {
        const message = deletePlan(database, project, date)
          ? `Deleted study plan: ${project.trim()}, ${date}.`
          : `Study plan not found: ${project.trim()}, ${date}. No plans were deleted.`;
        console.log(`Tool: ${message}`);
        return withCurrentPlans(database, message);
      }),
  );

  return [saveStudyPlanTool, deleteStudyPlanTool] as const;
}
