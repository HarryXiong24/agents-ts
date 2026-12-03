/** Validate todo storage, schemas, configuration files and prompt assembly offline. */

import { writeFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { InputTypeError, InputValueError } from "../agent/errors.js";
import { buildSystemPrompt } from "../agent/prompts.js";
import { TodoDraftRequest, isCalendarDate } from "../agent/schemas.js";
import { loadConfig, parseMcpConfig, readEnv, serverConnection } from "../config/index.js";
import { tempDir, tempStore } from "./helpers.js";

describe("TodoStore", () => {
  it("saves, updates duration, lists in insertion order and deletes", () => {
    const store = tempStore();
    expect(store.loadTodos()).toEqual([]);
    store.saveTodo(" Clean room ", 30, "2026-11-04");
    store.saveTodo("Python", 45, "2026-11-04");
    // Same name and date update only the duration and keep the original position.
    expect(store.saveTodo("Clean room", 50, "2026-11-04")).toEqual({
      project: "Clean room",
      minutes: 50,
      date: "2026-11-04",
    });
    expect(store.loadTodos().map((todo) => [todo.project, todo.minutes])).toEqual([
      ["Clean room", 50],
      ["Python", 45],
    ]);
    expect(store.deleteTodo("Clean room", "2026-11-04")).toBe(true);
    expect(store.deleteTodo("Clean room", "2026-11-04")).toBe(false);
    expect(store.loadTodos()).toHaveLength(1);
  });

  it("separates invalid types from invalid values", () => {
    const store = tempStore();
    expect(() => store.saveTodo("A", 30.5, "2026-11-04")).toThrow(InputTypeError);
    expect(() => store.saveTodo("A", true, "2026-11-04")).toThrow(InputTypeError);
    expect(() => store.saveTodo("A", 0, "2026-11-04")).toThrow(InputValueError);
    expect(() => store.saveTodo("  ", 30, "2026-11-04")).toThrow("must not be empty");
    expect(() => store.saveTodo("A", 30, "20261104")).toThrow("must use YYYY-MM-DD");
    expect(() => store.saveTodo("A", 30, "2026-02-30")).toThrow("valid date");
    expect(store.loadTodos()).toEqual([]);
  });
});

describe("schemas", () => {
  it("accepts only real calendar dates", () => {
    expect(isCalendarDate("2028-02-29")).toBe(true);
    expect(isCalendarDate("2026-02-29")).toBe(false);
    expect(isCalendarDate("2026-1-05")).toBe(false);
  });

  it("requires distinct, trimmed task names", () => {
    const base = { date: "2026-11-04", max_minutes: 60 };
    expect(TodoDraftRequest.safeParse({ ...base, projects: ["A", "A"] }).success).toBe(false);
    expect(TodoDraftRequest.safeParse({ ...base, projects: [" A"] }).success).toBe(false);
    expect(TodoDraftRequest.safeParse({ ...base, projects: ["A", "B"] }).success).toBe(true);
  });
});

describe("configuration", () => {
  it("reads only the given .env file and requires an API key", () => {
    const dir = tempDir();
    const envFile = path.join(dir, ".env");
    expect(readEnv(envFile)).toEqual({});
    expect(() => loadConfig({ envFile, mcpFile: path.join(dir, "none.json") })).toThrow(
      "Set GROQ_API_KEY",
    );
    writeFileSync(envFile, "GROQ_API_KEY=test-key\nAGENT_MODEL=demo\n");
    const settings = loadConfig({ envFile, mcpFile: path.join(dir, "none.json") });
    expect(settings.model.model).toBe("demo");
    expect(settings.model.maxRetries).toBe(1);
    expect(settings.mcp.servers).toEqual({});
  });

  it("substitutes ${NAME} from the local .env and validates servers", () => {
    const dir = tempDir();
    const file = path.join(dir, "mcp.json");
    writeFileSync(
      file,
      JSON.stringify({
        mcpServers: {
          calendar: {
            transport: "streamable_http",
            url: "http://127.0.0.1:9/mcp",
            headers: { Authorization: "Bearer ${TOKEN}" },
          },
          local: { command: "node", args: ["server.js"], cwd: "tools", env: { MODE: "$HOME" } },
        },
      }),
    );
    const config = parseMcpConfig(file, { TOKEN: "abc" });
    expect(config.servers.calendar!.headers).toEqual({ Authorization: "Bearer abc" });
    expect(config.servers.calendar!.require_approval).toBe(true);
    const local = serverConnection(config.servers.local!, "/app");
    // "node" means this Node.js binary; a literal $HOME is not expanded.
    expect(local).toMatchObject({
      command: process.execPath,
      cwd: "/app/tools",
      env: { MODE: "$HOME" },
    });

    expect(() => parseMcpConfig(file, {})).toThrow("${TOKEN}");
    writeFileSync(file, JSON.stringify({ mcpServers: { Bad: { command: "x" } } }));
    expect(() => parseMcpConfig(file, {})).toThrow("must use lowercase");
    writeFileSync(file, JSON.stringify({ mcpServers: { web: { transport: "streamable_http" } } }));
    expect(() => parseMcpConfig(file, {})).toThrow("need a url");
    writeFileSync(file, "{not json");
    expect(() => parseMcpConfig(file, {})).toThrow("not valid JSON");
  });
});

describe("system prompt", () => {
  it("separates saved todos from the latest draft", () => {
    const prompt = buildSystemPrompt(
      [{ project: "Use $& and {todos}", minutes: 5, date: "2026-11-04" }],
      { todos: [] },
    );
    // Data containing replacement patterns or braces is inserted literally.
    expect(prompt).toContain('"project": "Use $& and {todos}"');
    // The built-in summarizer keeps its summary in messages, not the system prompt.
    expect(prompt).not.toContain("# Earlier conversation summary");
    expect(prompt).toContain("This JSON is a candidate arrangement");
    expect(buildSystemPrompt([])).toContain("There is no active validated draft.");
  });
});
