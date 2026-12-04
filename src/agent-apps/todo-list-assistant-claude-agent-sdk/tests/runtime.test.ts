/**
 * Run the bundled Claude Code CLI through the Groq bridge against a loopback
 * mock of Groq. Opt in with TODO_TEST_CLAUDE_RUNTIME=1. It uses a temporary data
 * directory and a fake key, and sends nothing over the network.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { startModelBridge } from "../agent/model/index.js";
import type { ChatCompletionRequest } from "../agent/model/types.js";
import { ClaudeSession, buildOptions } from "../agent/runtime.js";
import { createToolServer } from "../agent/tools/index.js";
import { prepareDirectories, type AppConfig } from "../config/index.js";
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

describe.skipIf(!enabled)("bundled Claude Code CLI through the Groq bridge", () => {
  it("runs a tool round trip and keeps history between inputs", async () => {
    const groq = await startMockGroq(calculateThenAnswer);
    cleanups.push(() => groq.close());
    const dataDir = mkdtempSync(path.join(tmpdir(), "claude-groq-runtime-"));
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
    prepareDirectories(config);
    const bridge = await startModelBridge(config.model);
    cleanups.push(() => bridge.close());
    const session = new ClaudeSession(buildOptions(config, bridge, createToolServer()));
    cleanups.push(() => session.close());

    expect(await session.runTurn("How many minutes are seven 45-minute tasks?")).toBe(
      "That is 315 minutes.",
    );
    // The tool ran in this process and printed its line.
    expect(log.mock.calls.flat()).toContain("Tool: Calculating 45 multiply 7.");

    const chats = groq.requests.filter((request) => (request.body.tools ?? []).length > 0);
    // Only the two local tools reach the model; Claude Code's built-ins are off.
    expect(chats[0]!.body.tools!.map((item) => item.function.name).sort()).toEqual([
      "mcp__todo__calculate",
      "mcp__todo__get_current_time",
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
});
