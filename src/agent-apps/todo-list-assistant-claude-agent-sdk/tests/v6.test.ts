/**
 * Tool execution history: the per-conversation store, the PostToolUse and
 * PostToolUseFailure hooks that write it, and the get_tool_history tool.
 * The opt-in runtime tests check the same path through the real Claude Code CLI.
 */

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { HookCallback, HookInput } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import { newConversation } from "../agent/conversations.js";
import { toolHistoryHooks } from "../agent/hooks.js";
import { saveTodo } from "../agent/memory.js";
import { SYSTEM_PROMPT } from "../agent/prompts.js";
import { buildOptions } from "../agent/runtime.js";
import { ToolHistory } from "../agent/tool-history.js";
import { createToolHistoryTool } from "../agent/tools/history.js";
import { todosDatabase, toolHistoryDatabase, type AppConfig } from "../config/index.js";
import { testServices } from "./services.js";

const log = vi.spyOn(console, "log").mockImplementation(() => {});
const cleanups: (() => unknown)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    cleanup();
  }
  log.mockClear();
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "claude-tool-history-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** The history file of a fresh data directory; it does not exist yet. */
const tempFile = () => toolHistoryDatabase({ dataDir: tempDir() });

/** A record's local time with its UTC offset, such as 2026-12-07T21:30:05.123-08:00. */
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2}$/;

/** Call the hook registered for one event, as Claude Code would. */
function fire(history: ToolHistory, input: Record<string, unknown>) {
  const event = input.hook_event_name as "PostToolUse" | "PostToolUseFailure";
  const hook = toolHistoryHooks(history)![event]![0]!.hooks[0] as HookCallback;
  return hook({ session_id: "s", transcript_path: "", cwd: "", ...input } as HookInput, undefined, {
    signal: new AbortController().signal,
  });
}

/** The text of a tool result's first content block. */
function firstText(result: { content: { type: string }[] }): string {
  const block = result.content[0];
  return block && "text" in block && typeof block.text === "string" ? block.text : "";
}

describe("tool history store", () => {
  it("starts empty and returns records oldest first with four fields", () => {
    const history = new ToolHistory(tempFile(), "c1");
    expect(history.load()).toEqual([]);
    history.record("calculate", { a: 45, b: 7, operation: "multiply" }, "315");
    history.record("get_current_time", {}, "2026-12-07 21:30:05");

    const records = history.load();
    expect(records.map((item) => Object.keys(item))).toEqual([
      ["tool_name", "tool_args", "result", "timestamp"],
      ["tool_name", "tool_args", "result", "timestamp"],
    ]);
    expect(records[0]).toMatchObject({
      tool_name: "calculate",
      tool_args: { a: 45, b: 7, operation: "multiply" },
      result: "315",
    });
    expect(records[1]!.tool_name).toBe("get_current_time");
    expect(records[0]!.timestamp).toMatch(TIMESTAMP);
  });

  it("keeps only the latest ten records of each conversation", () => {
    const file = tempFile();
    const history = new ToolHistory(file, "c1");
    const other = new ToolHistory(file, "c2");
    other.record("calculate", { a: 1, b: 1, operation: "add" }, "2");
    for (let index = 1; index <= 12; index += 1) {
      history.record("calculate", { a: index, b: 0, operation: "add" }, String(index));
    }
    expect(history.load().map((item) => item.result)).toEqual([
      "3",
      "4",
      "5",
      "6",
      "7",
      "8",
      "9",
      "10",
      "11",
      "12",
    ]);
    // Another conversation keeps its own record and its own ten places.
    expect(other.load().map((item) => item.result)).toEqual(["2"]);
  });

  it("survives a restart: a new instance reads the same file", () => {
    const file = tempFile();
    new ToolHistory(file, "c1").record("save_todo", { project: "Python" }, "Saved.");
    expect(new ToolHistory(file, "c1").load()).toHaveLength(1);
    expect(new ToolHistory(file, "other").load()).toEqual([]);
  });

  it("uses its own file next to the todos", () => {
    const dataDir = tempDir();
    expect(toolHistoryDatabase({ dataDir })).toBe(path.join(dataDir, "tool_history.sqlite"));
    expect(toolHistoryDatabase({ dataDir })).not.toBe(todosDatabase({ dataDir }));
  });
});

describe("tool history hooks", () => {
  it("record a successful call with the tool's own name and its result text", async () => {
    const history = new ToolHistory(tempFile(), "c1");
    const output = await fire(history, {
      hook_event_name: "PostToolUse",
      tool_name: "mcp__todo__save_todo",
      tool_input: { project: "Python", minutes: 60, date: "2026-10-29" },
      tool_response: [{ type: "text", text: "Saved todo: Python." }],
      tool_use_id: "call_1",
    });
    expect(output).toEqual({});
    expect(history.load()).toEqual([
      expect.objectContaining({
        tool_name: "save_todo",
        tool_args: { project: "Python", minutes: 60, date: "2026-10-29" },
        result: "Saved todo: Python.",
      }),
    ]);
  });

  it("record a failed call with the error text the model received", async () => {
    const history = new ToolHistory(tempFile(), "c1");
    await fire(history, {
      hook_event_name: "PostToolUseFailure",
      tool_name: "mcp__todo__calculate",
      tool_input: { a: 1, b: 0, operation: "divide" },
      tool_use_id: "call_2",
      error: "The divisor must not be zero.",
    });
    expect(history.load()).toEqual([
      expect.objectContaining({ tool_name: "calculate", result: "The divisor must not be zero." }),
    ]);
  });

  it("leave history lookups out", async () => {
    const history = new ToolHistory(tempFile(), "c1");
    await fire(history, {
      hook_event_name: "PostToolUse",
      tool_name: "mcp__todo__get_tool_history",
      tool_input: {},
      tool_response: [{ type: "text", text: "[]" }],
      tool_use_id: "call_3",
    });
    expect(history.load()).toEqual([]);
  });

  it("report an unwritable history without failing the turn", async () => {
    const file = tempFile();
    // A directory where the database file should be cannot be opened.
    mkdirSync(file);
    const output = await fire(new ToolHistory(file, "c1"), {
      hook_event_name: "PostToolUse",
      tool_name: "mcp__todo__calculate",
      tool_input: {},
      tool_response: [{ type: "text", text: "2" }],
      tool_use_id: "call_4",
    });
    expect(output).toEqual({});
    expect(String(log.mock.calls.flat().at(-1))).toContain("Tool history: ");
  });

  it("are registered next to the todo hook", () => {
    const dataDir = tempDir();
    const config: AppConfig = {
      dataDir,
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
    const services = testServices(config, { conversationId: "c1" });
    const tools = services.toolServer;
    const options = buildOptions(
      config,
      { url: "http://127.0.0.1:1", token: "t", close: async () => {} },
      newConversation("todos"),
      services,
    );
    expect(Object.keys(options.hooks ?? {})).toEqual([
      "UserPromptSubmit",
      "PostToolUse",
      "PostToolUseFailure",
    ]);
    expect(tools.names).toContain("mcp__todo__get_tool_history");
  });
});

describe("get_tool_history", () => {
  it("returns the records as JSON without adding any", async () => {
    const history = new ToolHistory(tempFile(), "c1");
    const lookup = createToolHistoryTool(history);
    expect(lookup.inputSchema).toEqual({});
    expect(firstText(await lookup.handler({}, {}))).toBe("[]");
    expect(log.mock.calls.flat()).toContain("Tool: Reading recent tool history.");

    history.record("save_todo", { project: "Python" }, "Saved todo: Python.");
    const records = JSON.parse(firstText(await lookup.handler({}, {}))) as unknown[];
    expect(records).toEqual([expect.objectContaining({ tool_name: "save_todo" })]);
    // Reading does not change the history.
    expect(history.load()).toHaveLength(1);
  });

  it("does not see todos or another conversation's records", async () => {
    const dataDir = tempDir();
    saveTodo(todosDatabase({ dataDir }), "Python", 60, "2026-10-29");
    new ToolHistory(toolHistoryDatabase({ dataDir }), "c2").record("calculate", {}, "2");
    const lookup = createToolHistoryTool(new ToolHistory(toolHistoryDatabase({ dataDir }), "c1"));
    expect(firstText(await lookup.handler({}, {}))).toBe("[]");
  });

  it("throws on an unreadable history for the tool wrapper to stop the turn", async () => {
    const file = tempFile();
    mkdirSync(file);
    await expect(
      createToolHistoryTool(new ToolHistory(file, "c1")).handler({}, {}),
    ).rejects.toThrow("The tool history database cannot be opened");
  });

  it("is described in the system prompt", () => {
    expect(SYSTEM_PROMPT).toContain("# Reviewing tool history");
    expect(SYSTEM_PROMPT).toContain("`get_tool_history`");
  });
});
