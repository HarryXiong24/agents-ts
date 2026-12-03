/** Load the system prompt sent to Claude Code as its whole system prompt. */

import { readFileSync } from "node:fs";
import path from "node:path";

/** Keep Markdown assets separate from the TypeScript prompt loader. */
export const PROMPT_TEMPLATES_DIR = path.join(import.meta.dirname, "prompt-templates");

export const SYSTEM_PROMPT = readFileSync(
  path.join(PROMPT_TEMPLATES_DIR, "system-prompt.md"),
  "utf8",
).trim();
