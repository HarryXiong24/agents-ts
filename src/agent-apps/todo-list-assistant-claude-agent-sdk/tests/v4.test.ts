/**
 * Saved conversations: the menu, session options, how a saved turn ended and
 * the console messages. Saving and resuming with the real Claude Code CLI is in
 * runtime.test.ts.
 */

import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { SessionMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  endsWithAnswer,
  listConversations,
  newConversation,
  sessionOptions,
  type Conversation,
} from "../agent/conversations.js";
import { TurnFailed, buildOptions, type ClaudeSession } from "../agent/runtime.js";
import {
  loadConfig,
  loadPaths,
  prepareDirectories,
  workspace,
  type AppConfig,
} from "../config/index.js";
import { chat, selectConversation } from "../console.js";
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
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "claude-conversations-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A terminal that answers prompts from a script, then reports closed input. */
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

const SAVED: Conversation[] = [
  { id: "11111111-1111-4111-8111-111111111111", title: "study-english" },
  { id: "22222222-2222-4222-8222-222222222222", title: "study-python" },
];

describe("conversation menu", () => {
  it("returns a saved conversation by its listed number", async () => {
    const selection = await selectConversation(SAVED, scripted(["2"]));
    expect(selection).toEqual({ ...SAVED[1], saved: true });
    expect(printed()).toEqual(
      expect.arrayContaining(["1. study-english", "2. study-python", "0. New conversation"]),
    );
  });

  it("names a new conversation and rejects blank or duplicate names", async () => {
    const selection = await selectConversation(
      SAVED,
      scripted(["0", "   ", "0", "study-python", "0", "  Study-Python  "]),
    );
    // Names are trimmed and case-sensitive.
    expect(selection).toMatchObject({ title: "Study-Python", saved: false });
    expect(selection!.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(printed()).toContain("Conversation name must not be empty.");
    expect(printed()).toContain("That conversation already exists. Choose its number to continue.");
  });

  it("rejects anything but a listed number, 0 or exit", async () => {
    const selection = await selectConversation(SAVED, scripted(["3", "01", "1.0", "-1", "x", "1"]));
    expect(selection).toEqual({ ...SAVED[0], saved: true });
    expect(
      printed().filter((line) => line.startsWith("Enter a listed number, 0 to create")),
    ).toHaveLength(5);
  });

  it("exits from the menu or the name prompt, and shows an empty list", async () => {
    expect(await selectConversation([], scripted(["EXIT"]))).toBeNull();
    expect(printed()).toContain("No saved conversations yet.");
    expect(await selectConversation([], scripted(["0", "quit"]))).toBeNull();
  });
});

describe("session options", () => {
  it("start a new saved session with its ID and title, or resume a saved one", () => {
    const fresh = newConversation("study-python");
    expect(sessionOptions(fresh)).toEqual({
      persistSession: true,
      sessionId: fresh.id,
      title: "study-python",
    });
    // resume cannot be combined with sessionId, so a saved conversation passes only its ID.
    expect(sessionOptions({ ...SAVED[0]!, saved: true })).toEqual({
      persistSession: true,
      resume: SAVED[0]!.id,
    });
  });

  it("are part of the Claude Code options", () => {
    const config: AppConfig = {
      dataDir: tempDir(),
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
      { ...SAVED[1]!, saved: true },
      testServices(config),
    );
    expect(options).toMatchObject({ persistSession: true, resume: SAVED[1]!.id });
    expect(options.sessionId).toBeUndefined();
    expect(options.cwd).toBe(workspace(config));
  });
});

describe("saved transcripts", () => {
  /** A minimal transcript entry: only the fields endsWithAnswer reads. */
  const entry = (type: SessionMessage["type"], message: unknown): SessionMessage =>
    ({ type, message, uuid: "u", session_id: "s", parent_tool_use_id: null }) as SessionMessage;

  it("recognise a finished turn only by the model's final answer", () => {
    const input = entry("user", { role: "user", content: "Save a plan" });
    const answer = entry("assistant", { stop_reason: "end_turn", content: [] });
    const toolRequest = entry("assistant", { stop_reason: "tool_use", content: [] });
    const toolResult = entry("user", { role: "user", content: [{ type: "tool_result" }] });
    // Claude Code's own message after a failed model request.
    const apiError = entry("assistant", { model: "<synthetic>", stop_reason: "stop_sequence" });

    expect(endsWithAnswer([])).toBe(true);
    expect(endsWithAnswer([input, answer])).toBe(true);
    expect(endsWithAnswer([input])).toBe(false);
    expect(endsWithAnswer([input, toolRequest])).toBe(false);
    expect(endsWithAnswer([input, toolRequest, toolResult])).toBe(false);
    expect(endsWithAnswer([input, toolRequest, toolResult, apiError])).toBe(false);
  });

  it("are listed from this app's data directory only, with no model or key", async () => {
    const dataDir = tempDir();
    const previous = process.env.CLAUDE_CONFIG_DIR;
    cleanups.push(() => {
      if (previous === undefined) {
        delete process.env.CLAUDE_CONFIG_DIR;
      } else {
        process.env.CLAUDE_CONFIG_DIR = previous;
      }
    });
    // An .env without GROQ_API_KEY: the paths load, the full configuration does not.
    const envFile = path.join(dataDir, ".env");
    writeFileSync(envFile, "GROQ_MODEL=openai/gpt-oss-20b\n");
    const paths = loadPaths({ dataDir });
    expect(() => loadConfig({ envFile, dataDir })).toThrow("Set GROQ_API_KEY");

    prepareDirectories(paths);
    expect(process.env.CLAUDE_CONFIG_DIR).toBe(path.join(dataDir, "todo_claude_home"));
    expect(await listConversations(workspace(paths))).toEqual([]);
  });
});

describe("console with a saved conversation", () => {
  it("names the conversation and reports an unfinished last turn", async () => {
    const session: Pick<ClaudeSession, "runTurn"> = {
      runTurn: () => Promise.resolve("Your plan was saved."),
    };
    await chat(session as ClaudeSession, scripted(["Did it save?", "exit"]), {
      title: "study-python",
      unfinished: true,
    });
    expect(printed()).toContain("Conversation: study-python");
    expect(printed().some((line) => line.startsWith("The last turn in this conversation"))).toBe(
      true,
    );
    expect(printed()).toContain("Assistant: Your plan was saved.\n");
  });

  it("ends the chat after a failed turn and says how to continue", async () => {
    const seen: string[] = [];
    const session: Pick<ClaudeSession, "runTurn"> = {
      runTurn: (text) => {
        seen.push(text);
        return Promise.reject(new TurnFailed("API Error: 400 boom"));
      },
    };
    await chat(session as ClaudeSession, scripted(["Save a plan", "never sent"]));
    expect(seen).toEqual(["Save a plan"]);
    expect(printed()).toContain("Assistant: This turn failed. API Error: 400 boom");
    expect(printed()).toContain(
      "Saved messages are kept. Choose this conversation again to continue.\n",
    );
  });
});
