/**
 * Todos: save/update/delete rules, the save/delete tools and the per-input
 * context hook. Storage-specific checks for the SQLite database are in v3.test.ts.
 */

import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { HookInput } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import { newConversation } from "../agent/conversations.js";
import { TodoDrafts } from "../agent/drafts.js";
import { todosContext, todosContextHook } from "../agent/hooks.js";
import { TodoInputError, deleteTodo, loadTodos, saveTodo } from "../agent/memory.js";
import { buildOptions } from "../agent/runtime.js";
import { createTodoTools } from "../agent/tools/todos.js";
import type { AppConfig } from "../config/index.js";
import { testServices } from "./services.js";

const log = vi.spyOn(console, "log").mockImplementation(() => {});
const cleanups: (() => unknown)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    cleanup();
  }
  log.mockClear();
});

/** A database path in a fresh temporary directory; the file does not exist yet. */
function tempFile(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "claude-todos-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "todos.sqlite");
}

/** The text of a tool result's first content block. */
function firstText(result: { content: { type: string }[] }): string {
  const block = result.content[0];
  return block && "text" in block && typeof block.text === "string" ? block.text : "";
}

describe("todo storage", () => {
  it("starts empty, adds todos and updates the same name and date", () => {
    const file = tempFile();
    expect(loadTodos(file)).toEqual([]);
    saveTodo(file, " Python ", 60, "2026-10-29");
    saveTodo(file, "English", 30, "2026-10-29");
    saveTodo(file, "Python", 45, "2026-10-30");
    saveTodo(file, "Python", 90, "2026-10-29");
    // Exactly three fields per todo; the update changed only the matching key.
    expect(loadTodos(file)).toEqual([
      { project: "Python", minutes: 90, date: "2026-10-29" },
      { project: "English", minutes: 30, date: "2026-10-29" },
      { project: "Python", minutes: 45, date: "2026-10-30" },
    ]);
  });

  it("deletes only the matching todo and reports a miss", () => {
    const file = tempFile();
    expect(deleteTodo(file, "Python", "2026-10-29")).toBe(false);

    saveTodo(file, "Python", 60, "2026-10-29");
    saveTodo(file, "English", 30, "2026-10-29");
    expect(deleteTodo(file, "Python", "2026-10-29")).toBe(true);
    expect(deleteTodo(file, "Python", "2026-10-29")).toBe(false);
    expect(loadTodos(file)).toEqual([{ project: "English", minutes: 30, date: "2026-10-29" }]);
    expect(deleteTodo(file, "English", "2026-10-29")).toBe(true);
    expect(loadTodos(file)).toEqual([]);
  });

  it("rejects invalid todos before opening the database", () => {
    const file = tempFile();
    expect(() => saveTodo(file, "  ", 60, "2026-10-29")).toThrow(TodoInputError);
    for (const minutes of [0, 1441, 1.5]) {
      expect(() => saveTodo(file, "Python", minutes, "2026-10-29")).toThrow(TodoInputError);
    }
    for (const date of ["2026-02-30", "2026-1-5", "tomorrow"]) {
      expect(() => saveTodo(file, "Python", 60, date)).toThrow(TodoInputError);
      expect(() => deleteTodo(file, "Python", date)).toThrow(TodoInputError);
    }
    expect(existsSync(file)).toBe(false);
  });
});

describe("todo tools", () => {
  it("confirm a save with the full list and print the tool line", async () => {
    const file = tempFile();
    const [save] = createTodoTools(file);
    const result = await save.handler({ project: "Python", minutes: 60, date: "2026-10-29" }, {});
    expect(result.isError).toBeUndefined();
    const text = firstText(result);
    expect(text).toContain("Saved todo: Python, estimated 60 minutes, scheduled for 2026-10-29.");
    expect(text).toContain("# Current todo list");
    expect(text).toContain('"minutes": 60');
    expect(log).toHaveBeenCalledWith(
      "Tool: Saved todo: Python, estimated 60 minutes, scheduled for 2026-10-29.",
    );
  });

  it("report a missing todo and throw input errors for the tool wrapper", async () => {
    const file = tempFile();
    const [save, remove] = createTodoTools(file);
    const missing = await remove.handler({ project: "Python", date: "2026-10-29" }, {});
    expect(firstText(missing)).toContain(
      "Todo not found: Python, 2026-10-29. No todos were deleted.",
    );
    // Since V9 the wrapper in tools/index.ts turns this into a failed result (v9.test.ts).
    await expect(
      save.handler({ project: "Python", minutes: 0, date: "2026-10-29" }, {}),
    ).rejects.toThrow(
      new TodoInputError("Estimated duration must be an integer from 1 to 1440 minutes."),
    );
    expect(loadTodos(file)).toEqual([]);
  });
});

describe("saved todos in the model context", () => {
  it("adds the todos read just then to each input", async () => {
    const file = tempFile();
    saveTodo(file, "Python", 60, "2026-10-29");
    const hook = todosContextHook(file, new TodoDrafts(tempFile(), "c")).hooks[0]!;
    const input = {
      hook_event_name: "UserPromptSubmit",
      prompt: "What todos do I have?",
      session_id: "s",
      transcript_path: "",
      cwd: "",
    } as HookInput;
    const output = await hook(input, undefined, { signal: new AbortController().signal });
    expect(output).toMatchObject({ hookSpecificOutput: { hookEventName: "UserPromptSubmit" } });
    expect(JSON.stringify(output)).toContain("Python");

    // A later change is visible to the next input without restarting.
    deleteTodo(file, "Python", "2026-10-29");
    expect(todosContext(file)).toContain("[]");
  });

  it("explains an unreadable database instead of failing the input", () => {
    const file = tempFile();
    writeFileSync(file, "not a database");
    expect(todosContext(file)).toContain("Saved todos are unavailable");
  });

  it("is registered as a UserPromptSubmit hook", () => {
    const config: AppConfig = {
      dataDir: path.dirname(tempFile()),
      model: {
        apiKey: "gsk-test-not-real",
        model: "openai/gpt-oss-20b",
        baseUrl: "http://127.0.0.1:9",
        temperature: 0,
        timeoutMs: 5_000,
        maxRetries: 1,
      },
      summary: { triggerTokens: 500 },
      mcp: { servers: {} },
    };
    const options = buildOptions(
      config,
      { url: "http://127.0.0.1:1", token: "t", close: async () => {} },
      newConversation("todos"),
      testServices(config),
    );
    expect(options.hooks?.UserPromptSubmit).toHaveLength(1);
  });
});
