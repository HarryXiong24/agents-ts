/**
 * Hook callbacks that Claude Code calls back in this process.
 *
 * Claude Code builds the model request itself, so the application cannot edit
 * the system prompt before each model call. A UserPromptSubmit hook runs when
 * each console input arrives, before the first model request for it, and its
 * additionalContext is added to the conversation next to that input.
 *
 * Claude Code also runs the tools itself, so the application cannot wrap their
 * execution as the Python graph's tools node does. PostToolUse and
 * PostToolUseFailure hooks are where it sees each finished call instead.
 */

import type { HookCallbackMatcher, HookInput, Options } from "@anthropic-ai/claude-agent-sdk";

import { DraftStorageError, type TodoDrafts } from "./drafts.js";
import { ActiveSkillStorageError, type ActiveSkills } from "./active-skills.js";
import type { ExternalCalls } from "./mcp.js";
import { SKILL_TOOL_NAME, ownSkillName } from "./skills.js";
import { TodoStorageError, loadTodos } from "./memory.js";
import { formatDraft, formatTodos } from "./prompts.js";
import type { ToolHistory } from "./tool-history.js";
import { HISTORY_TOOL_NAME } from "./tools/history.js";
import { localToolName } from "./tools/index.js";

/** The todo list for one input, or an explanation when the database cannot be read. */
export function todosContext(database: string): string {
  try {
    return formatTodos(loadTodos(database));
  } catch (error) {
    if (error instanceof TodoStorageError) {
      return `Saved todos are unavailable: ${error.message} Do not describe saved todos as known.`;
    }
    throw error;
  }
}

/** The latest validated draft, kept apart from the saved todos. */
export function draftContext(drafts: TodoDrafts): string {
  try {
    return formatDraft(drafts.load());
  } catch (error) {
    if (error instanceof DraftStorageError) {
      return `# Latest validated proposal\nThe latest draft is unavailable: ${error.message} Do not treat historical proposals as current.`;
    }
    throw error;
  }
}

/**
 * Query the todos and the latest draft again for every input, so a restart,
 * another writer or a new draft is seen.
 */
export function todosContextHook(database: string, drafts: TodoDrafts): HookCallbackMatcher {
  return {
    hooks: [
      (input) =>
        Promise.resolve(
          input.hook_event_name === "UserPromptSubmit"
            ? {
                hookSpecificOutput: {
                  hookEventName: "UserPromptSubmit" as const,
                  additionalContext: `${todosContext(database)}\n\n${draftContext(drafts)}`,
                },
              }
            : {},
        ),
    ],
  };
}

/**
 * The result the model reads for a skill load. Claude Code's PostToolUse input
 * holds { success, commandName }; the model reads "Launching skill: <name>",
 * followed by the instructions as a separate message.
 */
function skillLoadText(response: unknown): string {
  const name = (response as { commandName?: unknown } | null)?.commandName;
  return typeof name === "string" ? `Launching skill: ${name}` : responseText(response);
}

/**
 * The text a tool returned. For an in-process MCP tool, Claude Code passes the
 * result's content blocks; their text parts are joined.
 */
function responseText(response: unknown): string {
  if (typeof response === "string") {
    return response;
  }
  const blocks = Array.isArray(response)
    ? (response as unknown[])
    : ((response as { content?: unknown } | null)?.content ?? response);
  if (!Array.isArray(blocks)) {
    return JSON.stringify(blocks ?? "");
  }
  return blocks
    .map((block: { type?: string; text?: string }) =>
      block.type === "text" ? (block.text ?? "") : JSON.stringify(block),
    )
    .join("\n");
}

/**
 * Record every executed tool call in the selected conversation's history.
 *
 * Claude Code calls PostToolUse after a successful call, with the tool's
 * result, and PostToolUseFailure after a failed one, with the error text: a
 * result marked isError (such as an invalid date) or arguments that do not
 * match the tool's schema. Both are recorded with the text the model received.
 * Lookups of the history itself are not recorded, so repeated lookups do not
 * fill the ten places or nest earlier lookups in later records. Calls of
 * external MCP servers are recorded too, under Claude Code's full name, and
 * their end is printed here (`external`).
 */
export function toolHistoryHooks(history: ToolHistory, external?: ExternalCalls): Options["hooks"] {
  const record = (input: HookInput): Promise<object> => {
    if (input.hook_event_name !== "PostToolUse" && input.hook_event_name !== "PostToolUseFailure") {
      return Promise.resolve({});
    }
    const name = localToolName(input.tool_name);
    // An external call's end is reported here; a local one reports itself.
    external?.finish(
      name,
      input.tool_use_id,
      input.hook_event_name === "PostToolUse" ? "success" : "error",
    );
    if (name === HISTORY_TOOL_NAME) {
      return Promise.resolve({});
    }
    const result =
      input.hook_event_name !== "PostToolUse"
        ? input.error
        : name === SKILL_TOOL_NAME
          ? skillLoadText(input.tool_response)
          : responseText(input.tool_response);
    history.tryRecord(name, input.tool_input, result);
    return Promise.resolve({});
  };
  return {
    PostToolUse: [{ hooks: [record] }],
    PostToolUseFailure: [{ hooks: [record] }],
  };
}

/**
 * Skill loads, with Claude Code's Skill tool (agent/skills.ts).
 *
 * The `skills` option pre-approves the tool, so the permission step would never
 * see a load. The PreToolUse hook answers "ask" for every load, which sends it to
 * canUseTool like any other call: the batch rules then count it against the
 * tool-call limit and refuse it in a mixed batch. After a successful load the
 * PostToolUse hook makes the skill active, which lets read_skill_file read its
 * reference files.
 */
export function skillHooks(active: ActiveSkills): Options["hooks"] {
  const ask = (): Promise<object> =>
    Promise.resolve({
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask" },
    });
  const loaded = (input: HookInput): Promise<object> => {
    if (input.hook_event_name !== "PostToolUse") {
      return Promise.resolve({});
    }
    const requested = (input.tool_input as { skill?: unknown } | null)?.skill;
    if (typeof requested === "string") {
      const name = ownSkillName(requested);
      try {
        active.add(name);
        console.log(`Tool: Loaded skill ${name}.`);
      } catch (error) {
        if (!(error instanceof ActiveSkillStorageError)) {
          throw error;
        }
        // The instructions still arrived; only read_skill_file will refuse.
        console.log(`Skills: ${error.message}`);
      }
    }
    return Promise.resolve({});
  };
  return {
    PreToolUse: [{ matcher: SKILL_TOOL_NAME, hooks: [ask] }],
    PostToolUse: [{ matcher: SKILL_TOOL_NAME, hooks: [loaded] }],
  };
}
