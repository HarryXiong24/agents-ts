/**
 * Human approval: the canUseTool callback, the console's approval prompt, the
 * options that send only protected tools to it, and the model-visible text.
 * Observation lines and the full permission path through the real Claude Code
 * CLI are checked by the opt-in runtime tests.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { CanUseTool } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import { approvalCallback, type ApprovalRequest, type Decision } from "../agent/approval.js";
import { newConversation } from "../agent/conversations.js";
import { SYSTEM_PROMPT } from "../agent/prompts.js";
import { TurnFailed, buildOptions, type ClaudeSession } from "../agent/runtime.js";
import { ToolHistory } from "../agent/tool-history.js";
import { createTodoTools } from "../agent/tools/todos.js";
import { toolHistoryDatabase, type AppConfig } from "../config/index.js";
import { ApprovalPrompt, chat } from "../console.js";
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
  const dir = mkdtempSync(path.join(tmpdir(), "claude-approval-"));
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

const DELETE = { project: "Clean room", date: "2026-11-06" };

/** Call the callback as Claude Code does for one in-process tool call. */
function ask(callback: CanUseTool, toolName = "mcp__todo__delete_todo", source = "sdk") {
  return callback(toolName, DELETE, {
    signal: new AbortController().signal,
    toolUseID: "delete-1",
    requestId: "r",
    mcpServer: { name: "todo", source },
  });
}

/** A callback whose human always gives `decision`, and the requests it saw. */
function withDecision(decision: Decision) {
  const history = new ToolHistory(toolHistoryDatabase({ dataDir: tempDir() }), "c1");
  const requests: ApprovalRequest[] = [];
  const callback = approvalCallback((request) => {
    requests.push(request);
    return Promise.resolve(decision);
  }, history);
  return { callback, history, requests };
}

describe("approval callback", () => {
  it("asks about the call and allows it unchanged after approval", async () => {
    const { callback, history, requests } = withDecision("approve");
    expect(await ask(callback)).toEqual({ behavior: "allow", updatedInput: DELETE });
    expect(requests).toEqual([{ toolName: "delete_todo", toolUseId: "delete-1", args: DELETE }]);
    // An approved call is recorded later by PostToolUse, once it has run.
    expect(history.load()).toEqual([]);
  });

  it("denies a rejected call and records the refusal", async () => {
    const { callback, history } = withDecision("reject");
    const result = await ask(callback);
    expect(result).toMatchObject({ behavior: "deny" });
    expect(result).not.toHaveProperty("interrupt");
    const refusal =
      "The user rejected this tool call. It was not executed. Do not retry this operation without a new user request.";
    expect(result).toHaveProperty("message", refusal);
    expect(history.load()).toEqual([
      expect.objectContaining({ tool_name: "delete_todo", tool_args: DELETE, result: refusal }),
    ]);
  });

  it("denies and stops the turn when the human leaves", async () => {
    const { callback, history } = withDecision("exit");
    expect(await ask(callback)).toMatchObject({ behavior: "deny", interrupt: true });
    expect(history.load()[0]!.result).toContain("without deciding. It was not executed.");
  });

  it("allows the other local tools at once and denies tools from elsewhere", async () => {
    const { callback, requests } = withDecision("reject");
    expect(await ask(callback, "mcp__todo__save_todo")).toEqual({
      behavior: "allow",
      updatedInput: DELETE,
    });
    // A server from configuration, or a tool that is not one of ours, never runs.
    expect(await ask(callback, "mcp__todo__delete_todo", "project")).toMatchObject({
      behavior: "deny",
    });
    expect(await ask(callback, "Bash")).toMatchObject({ behavior: "deny" });
    expect(requests).toEqual([]);
  });
});

describe("console approval prompt", () => {
  it("shows the request and asks again until it gets y or n", async () => {
    const prompt = new ApprovalPrompt(scripted(["maybe", " Y "]));
    const request = { toolName: "delete_todo", toolUseId: "delete-1", args: DELETE };
    expect(await prompt.ask(request)).toBe("approve");
    const lines = printed();
    expect(lines).toContain("Human approval required");
    expect(lines).toContain("Tool: delete_todo");
    expect(lines).toContain("Call ID: delete-1");
    expect(lines).toContain(JSON.stringify(DELETE, null, 2));
    expect(lines).toContain("Enter y to approve, n to reject, or exit to stop this turn.");
    expect(await new ApprovalPrompt(scripted(["no"])).ask(request)).toBe("reject");
  });

  it("treats exit, quit, Ctrl+C and Ctrl+D as leaving", async () => {
    const request = { toolName: "delete_todo", toolUseId: "delete-1", args: DELETE };
    for (const answers of [["exit"], ["QUIT"], []]) {
      const prompt = new ApprovalPrompt(scripted(answers));
      expect(await prompt.ask(request)).toBe("exit");
      expect(prompt.left).toBe(true);
    }
  });

  it("ends the chat after a turn stopped at the prompt", async () => {
    const prompt = new ApprovalPrompt(scripted([]));
    prompt.left = true;
    const runTurn = vi.fn(() =>
      Promise.reject(new TurnFailed("Claude Code turn ended with error_during_execution.")),
    );
    await chat({ runTurn } as unknown as ClaudeSession, scripted(["Delete it", "never"]), {
      approvals: prompt,
    });
    expect(runTurn).toHaveBeenCalledTimes(1);
    expect(printed()).toContain(
      "The tool call was not approved or executed, and this turn stopped.",
    );
    expect(printed().some((line) => line.includes("This turn failed"))).toBe(false);
  });
});

describe("options and model-visible text", () => {
  it("pre-approve nothing, so every call reaches canUseTool", () => {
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
    const services = testServices(config);
    const options = buildOptions(
      config,
      { url: "http://127.0.0.1:1", token: "t", close: async () => {} },
      newConversation("todos"),
      services,
    );
    expect(services.toolServer.names).toContain("mcp__todo__delete_todo");
    expect(options.allowedTools).toEqual([]);
    expect(options.canUseTool).toBeTypeOf("function");
    expect(options.permissionMode).toBe("default");
  });

  it("tell the model about approval and rejected requests", () => {
    expect(SYSTEM_PROMPT).toContain("may pause deletion requests for human approval");
    expect(SYSTEM_PROMPT).toContain(
      "Distinguish rejected requests from tools that actually executed.",
    );
    const [, deleteTool] = createTodoTools(path.join(tempDir(), "todos.sqlite"));
    expect(deleteTool.description).toContain("pauses for separate human approval");
  });
});
