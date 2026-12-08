/** Load the Markdown prompts and fill in the saved todos. */

import { readFileSync } from "node:fs";
import path from "node:path";

import type { TodoItem } from "./memory.js";
import type { TodoDraft } from "./schemas.js";

/** Keep Markdown assets separate from the TypeScript prompt loader. */
const PROMPT_TEMPLATES_DIR = path.join(import.meta.dirname, "prompt-templates");

function readTemplate(name: string): string {
  return readFileSync(path.join(PROMPT_TEMPLATES_DIR, name), "utf8").trim();
}

/** Claude Code's whole system prompt, fixed for the session. */
export const SYSTEM_PROMPT = readTemplate("system-prompt.md");

/**
 * Rules for skills, added to the system prompt only when there are skills.
 * Claude Code lists the skills' names and descriptions itself.
 */
export const SKILLS_PROMPT = readTemplate("skills-prompt.md");

/** The saved-todo section; `{todos}` is replaced by the JSON list. */
const TODO_LIST_PROMPT = readTemplate("todo-list-prompt.md");

/** Instructions for the separate draft generation query (agent/draft.ts). */
export const DRAFT_PROMPT = readTemplate("draft-prompt.md");

/**
 * Rules for the conversation summary. Claude Code writes the summary with its
 * own compaction prompt; this text is added to it as additional instructions.
 */
export const SUMMARY_PROMPT = readTemplate("summary-prompt.md");

/** The current todos as the model sees them, both before each input and after each change. */
export function formatTodos(todos: readonly TodoItem[]): string {
  return TODO_LIST_PROMPT.replace("{todos}", JSON.stringify(todos, null, 2));
}

/**
 * The latest validated proposal, kept apart from the saved todos. Without an
 * active draft the model is told so explicitly, because the history may still
 * show a proposal that a failed replacement cleared.
 */
export function formatDraft(draft: TodoDraft | null): string {
  if (draft === null) {
    return (
      "# Latest validated proposal\n" +
      "There is no active validated draft. Do not treat historical proposals " +
      "as current. Clarify ambiguous draft references before saving."
    );
  }
  return (
    "# Latest validated proposal\n" +
    "This JSON is a candidate arrangement, not evidence of saved records. " +
    "Only an explicit user save request authorizes save_todo. " +
    "The current saved list above remains authoritative.\n" +
    JSON.stringify(draft)
  );
}
