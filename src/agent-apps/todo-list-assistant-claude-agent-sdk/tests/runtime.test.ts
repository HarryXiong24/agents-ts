/**
 * Run the bundled Claude Code CLI through the Groq bridge against a loopback
 * mock of Groq. Opt in with TODO_TEST_CLAUDE_RUNTIME=1. It uses a temporary data
 * directory and a fake key, and sends nothing over the network.
 */

import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  lastTurnFinished,
  listConversations,
  newConversation,
  type Selection,
} from "../agent/conversations.js";
import { loadPlans } from "../agent/memory.js";
import { startModelBridge } from "../agent/model/index.js";
import type { ChatCompletionRequest } from "../agent/model/types.js";
import { ClaudeSession, TurnFailed, buildOptions } from "../agent/runtime.js";
import { createToolServer } from "../agent/tools/index.js";
import { plansDatabase, prepareDirectories, workspace, type AppConfig } from "../config/index.js";
import { startMockGroq, type Reply } from "./mock-groq.js";

const enabled = process.env.TODO_TEST_CLAUDE_RUNTIME === "1";
const log = vi.spyOn(console, "log").mockImplementation(() => {});
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

/** Ask for calculate once per user input, then answer with text. */
function calculateThenAnswer(body: ChatCompletionRequest): Reply {
  const last = body.messages.at(-1);
  const offersCalculate = body.tools?.some((item) => item.function.name === "mcp__todo__calculate");
  if (offersCalculate && last?.role === "user") {
    return {
      call: { name: "mcp__todo__calculate", arguments: { a: 45, b: 7, operation: "multiply" } },
    };
  }
  return { text: last?.role === "tool" ? `That is ${last.content} minutes.` : "Plain answer." };
}

/**
 * Start mock Groq and the bridge over a temporary data directory; `open` starts
 * a Claude Code process for a conversation, as one run of the app would.
 */
async function startRuntime(script: (body: ChatCompletionRequest) => Reply) {
  const groq = await startMockGroq(script);
  cleanups.push(() => groq.close());
  // The real path: transcripts are grouped by the working directory's real path.
  const dataDir = realpathSync(mkdtempSync(path.join(tmpdir(), "claude-groq-runtime-")));
  cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const config: AppConfig = {
    dataDir,
    model: {
      apiKey: "gsk-test-not-real",
      model: "openai/gpt-oss-20b",
      baseUrl: groq.baseUrl,
      temperature: 0,
      timeoutMs: 10_000,
      maxRetries: 0,
    },
  };
  const previous = process.env.CLAUDE_CONFIG_DIR;
  cleanups.push(() => {
    if (previous === undefined) {
      delete process.env.CLAUDE_CONFIG_DIR;
    } else {
      process.env.CLAUDE_CONFIG_DIR = previous;
    }
  });
  prepareDirectories(config);
  const bridge = await startModelBridge(config.model);
  cleanups.push(() => bridge.close());
  const open = (conversation: Selection): ClaudeSession => {
    const session = new ClaudeSession(
      buildOptions(config, bridge, createToolServer(plansDatabase(config)), conversation),
    );
    cleanups.push(() => session.close());
    return session;
  };
  return { groq, config, open };
}

/** One new conversation in a fresh data directory. */
async function startSession(script: (body: ChatCompletionRequest) => Reply) {
  const runtime = await startRuntime(script);
  return { ...runtime, session: runtime.open(newConversation("test")) };
}

/** The messages of the current input: everything after the last assistant message. */
function currentInput(body: ChatCompletionRequest): string {
  const lastAnswer = body.messages.findLastIndex((message) => message.role === "assistant");
  return JSON.stringify(body.messages.slice(lastAnswer + 1));
}

/** Save one plan for the first input, then answer; answer plainly afterwards. */
function saveThenAnswer(body: ChatCompletionRequest): Reply {
  if (body.messages.at(-1)?.role === "tool") {
    return { text: "Saved." };
  }
  if (currentInput(body).includes("Save a 60-minute Python plan")) {
    return {
      call: {
        name: "mcp__todo__save_study_plan",
        arguments: { project: "Python", minutes: 60, date: "2026-10-29" },
      },
    };
  }
  return { text: "You have one plan." };
}

describe.skipIf(!enabled)("bundled Claude Code CLI through the Groq bridge", () => {
  it("runs a tool round trip and keeps history between inputs", async () => {
    const { groq, session } = await startSession(calculateThenAnswer);

    expect(await session.runTurn("How many minutes are seven 45-minute tasks?")).toBe(
      "That is 315 minutes.",
    );
    // The tool ran in this process and printed its line.
    expect(log.mock.calls.flat()).toContain("Tool: Calculating 45 multiply 7.");

    const chats = groq.requests.filter((request) => (request.body.tools ?? []).length > 0);
    // Only the local tools reach the model; Claude Code's built-ins are off.
    expect(chats[0]!.body.tools!.map((item) => item.function.name).sort()).toEqual([
      "mcp__todo__calculate",
      "mcp__todo__delete_study_plan",
      "mcp__todo__get_current_time",
      "mcp__todo__save_study_plan",
    ]);
    expect(chats[0]!.body.model).toBe("openai/gpt-oss-20b");
    expect(chats[0]!.body.messages[0]).toMatchObject({ role: "system" });
    expect(JSON.stringify(chats[0]!.body.messages[0])).toContain("Todo List Assistant Agent");
    expect(chats[1]!.body.messages.at(-1)).toEqual({
      role: "tool",
      tool_call_id: "call_1",
      content: "315",
    });

    // A second input: Claude Code sends the earlier exchange again by itself.
    await session.runTurn("Thanks!");
    const latest = JSON.stringify(groq.requests.at(-1)!.body.messages);
    expect(latest).toContain("How many minutes are seven 45-minute tasks?");
    expect(latest).toContain("Thanks!");
  }, 60_000);

  it("saves a plan and shows the saved plans with each input", async () => {
    const { groq, config, session } = await startSession(saveThenAnswer);

    expect(await session.runTurn("Save a 60-minute Python plan for 2026-10-29.")).toBe("Saved.");
    const saved = [{ project: "Python", minutes: 60, date: "2026-10-29" }];
    expect(loadPlans(plansDatabase(config))).toEqual(saved);

    const chats = groq.requests.filter((request) => (request.body.tools ?? []).length > 0);
    // The UserPromptSubmit hook added the empty list next to the first input.
    expect(currentInput(chats[0]!.body)).toContain("# Current study plans");
    expect(currentInput(chats[0]!.body)).toContain("[]");
    // The tool result reports the save and lists the plans after it.
    const result = chats[1]!.body.messages.at(-1)!;
    expect(result.role).toBe("tool");
    expect(result.content).toContain("Saved study plan: Python, 60 minutes, on 2026-10-29.");
    expect(result.content).toContain('"project": "Python"');
    expect(log.mock.calls.flat()).toContain(
      "Tool: Saved study plan: Python, 60 minutes, on 2026-10-29.",
    );

    // The next input is sent with the list read from the file again.
    expect(await session.runTurn("What plans do I have?")).toBe("You have one plan.");
    const latest = currentInput(groq.requests.at(-1)!.body);
    expect(latest).toContain("What plans do I have?");
    expect(latest).toContain("# Current study plans");
    expect(latest).toContain('\\"minutes\\": 60');
  }, 60_000);

  it("saves conversations and resumes one in a new Claude Code process", async () => {
    const { groq, config, open } = await startRuntime(() => ({ text: "Noted." }));
    const python = open(newConversation("study-python"));
    await python.runTurn("I want to learn decorators.");
    await python.close();
    const english = open(newConversation("study-english"));
    await english.runTurn("I want to practise listening.");
    await english.close();

    // Listed from the transcripts, most recently used first, with no model call.
    const before = groq.requests.length;
    const saved = await listConversations(workspace(config));
    expect(saved.map((conversation) => conversation.title)).toEqual([
      "study-english",
      "study-python",
    ]);
    expect(groq.requests).toHaveLength(before);
    expect(await lastTurnFinished(saved[1]!.id, workspace(config))).toBe(true);

    // A new process resumes study-python: its history comes back, the other one's does not.
    const resumed = open({ ...saved[1]!, saved: true });
    await resumed.runTurn("What did I want to learn?");
    const latest = JSON.stringify(groq.requests.at(-1)!.body.messages);
    expect(latest).toContain("I want to learn decorators.");
    expect(latest).toContain("What did I want to learn?");
    expect(latest).not.toContain("practise listening");
  }, 90_000);

  it("keeps a completed save after a failed model call and does not repeat it", async () => {
    let failAfterTool = true;
    const { groq, config, open } = await startRuntime((body) =>
      failAfterTool && body.messages.at(-1)?.role === "tool"
        ? { status: 400, message: "boom" }
        : saveThenAnswer(body),
    );
    const conversation = newConversation("plans");
    const first = open(conversation);
    const failure = first.runTurn("Save a 60-minute Python plan for 2026-10-29.");
    await expect(failure).rejects.toThrow(TurnFailed);
    await expect(failure).rejects.toThrow("API Error: 400");
    await first.close();

    // The save committed before the failure; the transcript stops before an answer.
    expect(loadPlans(plansDatabase(config))).toHaveLength(1);
    expect(await lastTurnFinished(conversation.id, workspace(config))).toBe(false);

    failAfterTool = false;
    const resumed = open({ ...conversation, saved: true });
    expect(await resumed.runTurn("Did that work?")).toBe("You have one plan.");
    // The saved tool result went back to the model; the save itself ran once.
    const messages = groq.requests.at(-1)!.body.messages;
    expect(messages.some((message) => message.role === "tool")).toBe(true);
    expect(
      log.mock.calls.flat().filter((line) => String(line).startsWith("Tool: Saved study plan")),
    ).toHaveLength(1);
    await resumed.close();
    expect(await lastTurnFinished(conversation.id, workspace(config))).toBe(true);
  }, 90_000);
});
