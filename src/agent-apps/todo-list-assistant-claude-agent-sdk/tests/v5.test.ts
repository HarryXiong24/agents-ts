/**
 * Todo naming with fresh storage, the summary setting, when a summary is due,
 * and the console around a summary. Compaction with the real Claude Code CLI is
 * in runtime.test.ts.
 */

import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { SessionMessage } from "@anthropic-ai/claude-agent-sdk";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";

import { loadTodos } from "../agent/memory.js";
import { SUMMARY_PROMPT, formatTodos } from "../agent/prompts.js";
import { TurnFailed, type ClaudeSession } from "../agent/runtime.js";
import {
  MIN_FINISHED_TURNS,
  Summarizer,
  estimateTokens,
  finishedTurns,
  savedTexts,
  summaryDue,
} from "../agent/summaries.js";
import { claudeHome, loadConfig, todosDatabase, workspace } from "../config/index.js";
import { chat } from "../console.js";
import { InputClosedError, type Terminal } from "../terminal.js";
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
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "claude-todos-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function scripted(answers: string[]): Terminal {
  return {
    ask: () => {
      const next = answers.shift();
      return next === undefined
        ? Promise.reject(new InputClosedError("done"))
        : Promise.resolve(next);
    },
    close: () => {},
  };
}

const printed = (): string[] => log.mock.calls.map((args) => args.join(" "));

/** A transcript entry with only the fields the summary checks read. */
const entry = (type: SessionMessage["type"], message: unknown): SessionMessage =>
  ({ type, message, uuid: "u", session_id: "s", parent_tool_use_id: null }) as SessionMessage;
const input = (text: string) => entry("user", { role: "user", content: text });
const answer = (text: string) =>
  entry("assistant", { stop_reason: "end_turn", content: [{ type: "text", text }] });

/** Three finished turns of 40 characters each way: 3 × 2 × (10 + 3) = 78 tokens. */
const THREE_TURNS = [1, 2, 3].flatMap(() => [input("u".repeat(40)), answer("a".repeat(40))]);

describe("todo naming and fresh storage", () => {
  it("uses todos.sqlite and a new Claude Code home, ignoring older files", () => {
    const dataDir = tempDir();
    const paths = { dataDir };
    // Data from earlier versions: a study plan database in the same directory.
    const old = new Database(path.join(dataDir, "study_plans.sqlite"));
    old.exec("CREATE TABLE study_plans (project TEXT, minutes INTEGER, date TEXT)");
    old.prepare("INSERT INTO study_plans VALUES ('Python', 60, '2026-10-29')").run();
    old.close();

    expect(todosDatabase(paths)).toBe(path.join(dataDir, "todos.sqlite"));
    expect(claudeHome(paths)).toBe(path.join(dataDir, "todo_claude_home"));
    expect(loadTodos(todosDatabase(paths))).toEqual([]);
  });

  it("exposes save_todo and delete_todo and shows todos with the todo template", () => {
    const dir = tempDir();
    const tools = testServices({ dataDir: dir }).toolServer;
    expect(tools.names).toEqual([
      "mcp__todo__get_current_time",
      "mcp__todo__calculate",
      "mcp__todo__save_todo",
      "mcp__todo__delete_todo",
      "mcp__todo__list_todos",
      "mcp__todo__generate_todo_draft",
      "mcp__todo__get_tool_history",
    ]);
    const text = formatTodos([{ project: "Clean room", minutes: 30, date: "2026-11-04" }]);
    expect(text).toContain("# Current todo list");
    expect(text).toContain('"project": "Clean room"');
    expect(text).not.toContain("{todos}");
  });
});

describe("summary setting", () => {
  const load = (content: string) => {
    const dir = tempDir();
    const envFile = path.join(dir, ".env");
    writeFileSync(envFile, `GROQ_API_KEY=gsk-test-not-real\n${content}`);
    return () => loadConfig({ envFile, dataDir: dir });
  };

  it("defaults to 500 and reads only this app's .env", () => {
    const previous = process.env.SUMMARY_TRIGGER_TOKENS;
    process.env.SUMMARY_TRIGGER_TOKENS = "7";
    cleanups.push(() => {
      if (previous === undefined) {
        delete process.env.SUMMARY_TRIGGER_TOKENS;
      } else {
        process.env.SUMMARY_TRIGGER_TOKENS = previous;
      }
    });
    expect(load("")().summary).toEqual({ triggerTokens: 500 });
    expect(load("SUMMARY_TRIGGER_TOKENS=6000\n")().summary).toEqual({ triggerTokens: 6000 });
  });

  it("rejects an explicit value that is not a positive integer", () => {
    for (const value of ["0", "-5", "1.5", "many"]) {
      expect(load(`SUMMARY_TRIGGER_TOKENS=${value}\n`)).toThrow(
        "SUMMARY_TRIGGER_TOKENS must be a positive integer",
      );
    }
  });
});

describe("when a summary is due", () => {
  it("estimates four characters per token plus three per message", () => {
    expect(estimateTokens([])).toBe(0);
    expect(estimateTokens(["abcd", "abcde"])).toBe(1 + 3 + 2 + 3);
  });

  it("counts tool calls and results and finishes turns only at answers", () => {
    const toolCall = entry("assistant", {
      stop_reason: "tool_use",
      content: [{ type: "tool_use", name: "mcp__todo__save_todo", input: { project: "Gym" } }],
    });
    const toolResult = entry("user", {
      content: [{ type: "tool_result", content: [{ type: "text", text: "Saved todo: Gym" }] }],
    });
    const boundary = entry("system", undefined);
    const messages = [boundary, input("Add gym"), toolCall, toolResult, answer("Done.")];
    const texts = savedTexts(messages);
    expect(texts).toHaveLength(4);
    expect(texts[1]).toContain("mcp__todo__save_todo");
    expect(texts[2]).toBe("Saved todo: Gym");
    expect(finishedTurns(messages)).toBe(1);
  });

  it("leaves Claude Code's record of the /compact command out of the estimate", () => {
    const command = input(
      "<command-name>/compact</command-name>\n<command-args>long instructions</command-args>",
    );
    const output = input("<local-command-stdout>Compacted </local-command-stdout>");
    expect(savedTexts([input("Summary"), answer("Answer"), command, output])).toEqual([
      "Summary",
      "Answer",
    ]);
  });

  it("starts exactly at the threshold, with enough finished turns", () => {
    // 78 tokens saved + the new input "abcd" (1 + 3) = 82.
    expect(summaryDue(THREE_TURNS, "abcd", { triggerTokens: 82 })).toBe(true);
    expect(summaryDue(THREE_TURNS, "abcd", { triggerTokens: 83 })).toBe(false);
    // Two long finished turns are not enough, however large.
    const twoTurns = THREE_TURNS.slice(0, 4);
    expect(finishedTurns(twoTurns)).toBe(MIN_FINISHED_TURNS - 1);
    expect(summaryDue(twoTurns, "x".repeat(10_000), { triggerTokens: 1 })).toBe(false);
  });

  it("does nothing for a conversation that has no transcript yet", async () => {
    const compact = vi.fn();
    const summarizer = new Summarizer(
      { triggerTokens: 1 },
      "33333333-3333-4333-8333-333333333333",
      workspace({ dataDir: tempDir() }),
    );
    expect(await summarizer.summarizeIfDue({ compact }, "hello")).toBe(false);
    expect(compact).not.toHaveBeenCalled();
  });

  it("asks for a short todo-oriented summary that is not the todo source of truth", () => {
    expect(SUMMARY_PROMPT).toContain("approximately 100-150 tokens");
    expect(SUMMARY_PROMPT).toContain("this summary is not their source of truth");
  });
});

describe("console around a summary", () => {
  it("summarizes before the input and prints a notice after the answer", async () => {
    const order: string[] = [];
    const session: Pick<ClaudeSession, "runTurn"> = {
      runTurn: (text) => {
        order.push(`turn ${text}`);
        return Promise.resolve("Your goal is decorators.");
      },
    };
    const summarizer = {
      summarizeIfDue: (_session: unknown, text: string) => {
        order.push(`summary before ${text}`);
        return Promise.resolve(true);
      },
    } as unknown as Summarizer;
    await chat(session as ClaudeSession, scripted(["What is my goal?", "exit"]), { summarizer });
    expect(order).toEqual(["summary before What is my goal?", "turn What is my goal?"]);
    const lines = printed();
    const reply = lines.indexOf("Assistant: Your goal is decorators.\n");
    expect(lines[reply + 1]).toBe(
      "Context: Earlier conversation summarized; the latest exchange kept.\n",
    );
  });

  it("ends the chat when the summary fails, without sending the input", async () => {
    const runTurn = vi.fn();
    const summarizer = {
      summarizeIfDue: () =>
        Promise.reject(new TurnFailed("The conversation summary failed: API Error: 400")),
    } as unknown as Summarizer;
    await chat({ runTurn } as unknown as ClaudeSession, scripted(["Next", "never"]), {
      summarizer,
    });
    expect(runTurn).not.toHaveBeenCalled();
    expect(printed()).toContain(
      "Assistant: This turn failed. The conversation summary failed: API Error: 400",
    );
  });
});
