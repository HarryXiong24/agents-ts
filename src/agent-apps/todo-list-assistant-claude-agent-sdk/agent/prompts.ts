/** Load the Markdown prompts and fill in the saved study plans. */

import { readFileSync } from "node:fs";
import path from "node:path";

import type { StudyPlan } from "./memory.js";

/** Keep Markdown assets separate from the TypeScript prompt loader. */
const PROMPT_TEMPLATES_DIR = path.join(import.meta.dirname, "prompt-templates");

function readTemplate(name: string): string {
  return readFileSync(path.join(PROMPT_TEMPLATES_DIR, name), "utf8").trim();
}

/** Claude Code's whole system prompt, fixed for the session. */
export const SYSTEM_PROMPT = readTemplate("system-prompt.md");

/** The saved-plan section; `{plans}` is replaced by the JSON list. */
const STUDY_PLANS_PROMPT = readTemplate("study-plans-prompt.md");

/** The current plans as the model sees them, both before each input and after each change. */
export function formatPlans(plans: readonly StudyPlan[]): string {
  return STUDY_PLANS_PROMPT.replace("{plans}", JSON.stringify(plans, null, 2));
}
