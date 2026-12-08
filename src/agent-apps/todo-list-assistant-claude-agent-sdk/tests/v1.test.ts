/** V1 offline checks: tools, configuration, the Groq bridge and the console. */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { startModelBridge } from "../agent/model/index.js";
import { toServerSentEvents } from "../agent/model/sse.js";
import { toAnthropicMessage, toChatCompletion } from "../agent/model/translate.js";
import type { AnthropicRequest } from "../agent/model/types.js";
import { newConversation } from "../agent/conversations.js";
import { buildOptions, type ClaudeSession } from "../agent/runtime.js";
import { calculateTool } from "../agent/tools/calculator.js";
import { getCurrentTimeTool } from "../agent/tools/time.js";
import { loadConfig, type AppConfig, type ModelConfig } from "../config/index.js";
import { chat } from "../console.js";
import { InputClosedError, type Terminal } from "../terminal.js";
import { startMockGroq } from "./mock-groq.js";
import { testServices } from "./services.js";

const log = vi.spyOn(console, "log").mockImplementation(() => {});
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "claude-groq-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const MODEL: ModelConfig = {
  apiKey: "gsk-test-not-real",
  model: "openai/gpt-oss-20b",
  baseUrl: "http://127.0.0.1:9",
  temperature: 0,
  timeoutMs: 5_000,
  maxRetries: 1,
};

describe("local tools", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("calculates and throws input errors for the tool wrapper", async () => {
    const calculate = (a: number, b: number, operation: "multiply" | "divide") =>
      calculateTool.handler({ a, b, operation }, {});
    expect(await calculate(45, 7, "multiply")).toEqual({
      content: [{ type: "text", text: "315" }],
    });
    expect(await calculate(315, 60, "divide")).toEqual({
      content: [{ type: "text", text: "5.25" }],
    });
    // Since V9 the wrapper in tools/index.ts turns these into failed results (v9.test.ts).
    await expect(calculate(1, 0, "divide")).rejects.toThrow("The divisor must not be zero.");
    await expect(calculate(Number.MAX_VALUE, 10, "multiply")).rejects.toThrow(
      "The result is outside the supported numeric range.",
    );
  });

  it("formats local time and serves the local tools in process", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 4, 9, 5, 7));
    expect(await getCurrentTimeTool.handler({}, {})).toEqual({
      content: [{ type: "text", text: "2026-11-04 09:05:07" }],
    });
    const dir = tempDir();
    const tools = testServices({ dataDir: dir }).toolServer;
    expect(tools.server).toMatchObject({ type: "sdk", name: "todo" });
    expect(tools.names).toEqual([
      "mcp__todo__get_current_time",
      "mcp__todo__calculate",
      "mcp__todo__save_todo",
      "mcp__todo__delete_todo",
      "mcp__todo__list_todos",
      "mcp__todo__generate_todo_draft",
      "mcp__todo__get_tool_history",
    ]);
  });
});

describe("configuration and isolation", () => {
  it("reads only this app's .env and needs a Groq key", () => {
    const dir = tempDir();
    const envFile = path.join(dir, ".env");
    expect(() => loadConfig({ envFile, dataDir: dir })).toThrow("Set GROQ_API_KEY");
    writeFileSync(envFile, "GROQ_API_KEY=gsk-test\nGROQ_BASE_URL=https://example.test/\n");
    const config = loadConfig({ envFile, dataDir: dir });
    expect(config.model).toMatchObject({
      model: "openai/gpt-oss-20b",
      baseUrl: "https://example.test",
    });
  });

  it("points Claude Code at the bridge and keeps personal setup out", () => {
    const dir = tempDir();
    const config: AppConfig = {
      model: MODEL,
      dataDir: dir,
      summary: { triggerTokens: 500 },
      mcp: { servers: {} },
    };
    const options = buildOptions(
      config,
      { url: "http://127.0.0.1:1", token: "t", close: async () => {} },
      newConversation("study-python"),
      testServices(config),
    );
    expect(options.model).toBe("openai/gpt-oss-20b");
    expect(options.tools).toEqual([]);
    expect(options.settingSources).toEqual([]);
    expect(options.strictMcpConfig).toBe(true);
    // Nothing is pre-approved: canUseTool decides about every call.
    expect(options.allowedTools).toEqual([]);
    expect(options.env).toMatchObject({
      ANTHROPIC_BASE_URL: "http://127.0.0.1:1",
      ANTHROPIC_API_KEY: "t",
      ANTHROPIC_DEFAULT_HAIKU_MODEL: "openai/gpt-oss-20b",
      CLAUDE_CODE_MAX_RETRIES: "1",
      CLAUDE_CONFIG_DIR: path.join(dir, "todo_claude_home"),
      PATH: process.env.PATH,
    });
    // The Groq key itself never reaches Claude Code.
    expect(JSON.stringify(options.env)).not.toContain(MODEL.apiKey);
  });
});

describe("Anthropic <-> Groq translation", () => {
  const request: AnthropicRequest = {
    model: "openai/gpt-oss-20b",
    system: [
      { type: "text", text: "Billing header" },
      { type: "text", text: "Be brief." },
    ],
    messages: [
      { role: "user", content: "7 x 45?" },
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "hidden" },
          {
            type: "tool_use",
            id: "t1",
            name: "mcp__todo__calculate",
            input: { a: 45, b: 7, operation: "multiply" },
          },
        ],
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "315" }] },
          { type: "text", text: "and in hours?" },
        ],
      },
    ],
    tools: [
      { name: "mcp__todo__calculate", description: "Calc", input_schema: { type: "object" } },
    ],
    tool_choice: { type: "auto" },
    max_tokens: 512,
    stream: true,
  };

  it("maps system, tool calls, tool results and tools", () => {
    expect(toChatCompletion(request, { temperature: 0 })).toEqual({
      model: "openai/gpt-oss-20b",
      temperature: 0,
      max_completion_tokens: 512,
      tool_choice: "auto",
      tools: [
        {
          type: "function",
          function: {
            name: "mcp__todo__calculate",
            description: "Calc",
            parameters: { type: "object" },
          },
        },
      ],
      messages: [
        { role: "system", content: "Billing header\nBe brief." },
        { role: "user", content: "7 x 45?" },
        {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "t1",
              type: "function",
              function: {
                name: "mcp__todo__calculate",
                arguments: '{"a":45,"b":7,"operation":"multiply"}',
              },
            },
          ],
        },
        { role: "tool", tool_call_id: "t1", content: "315" },
        { role: "user", content: "and in hours?" },
      ],
    });
  });

  it("maps a Groq tool call to tool_use and streams the full event sequence", () => {
    const message = toAnthropicMessage(
      {
        id: "abc",
        choices: [
          {
            finish_reason: "tool_calls",
            message: {
              content: null,
              tool_calls: [{ id: "c1", function: { name: "x", arguments: '{"a":1}' } }],
            },
          },
        ],
        usage: { prompt_tokens: 12, completion_tokens: 3 },
      },
      "m",
    );
    expect(message).toMatchObject({
      id: "msg_abc",
      stop_reason: "tool_use",
      content: [{ type: "tool_use", id: "c1", name: "x", input: { a: 1 } }],
      usage: { input_tokens: 12, output_tokens: 3 },
    });
    const events = [...toServerSentEvents(message).matchAll(/^event: (\w+)$/gm)].map(
      (match) => match[1],
    );
    expect(events).toEqual([
      "message_start",
      "content_block_start",
      "content_block_delta",
      "content_block_stop",
      "message_delta",
      "message_stop",
    ]);
  });

  it("serves Messages with a token and passes Groq errors through", async () => {
    let fail = false;
    const groq = await startMockGroq(() =>
      fail ? { status: 429, message: "Rate limit reached", retryAfter: "13" } : { text: "Hello" },
    );
    cleanups.push(() => groq.close());
    const bridge = await startModelBridge({ ...MODEL, baseUrl: groq.baseUrl });
    cleanups.push(() => bridge.close());
    const post = (body: unknown, token = bridge.token) =>
      fetch(`${bridge.url}/v1/messages?beta=true`, {
        method: "POST",
        headers: { "x-api-key": token, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const body = {
      model: "openai/gpt-oss-20b",
      messages: [{ role: "user", content: "hi" }],
      max_tokens: 50,
    };

    expect((await post(body, "wrong")).status).toBe(401);
    const ok = (await (await post(body)).json()) as { content: { text: string }[] };
    expect(ok.content[0]!.text).toBe("Hello");
    expect(groq.requests[0]!.authorization).toBe(`Bearer ${MODEL.apiKey}`);
    const count = await fetch(`${bridge.url}/v1/messages/count_tokens`, {
      method: "POST",
      headers: { "x-api-key": bridge.token },
    });
    expect(count.status).toBe(404);

    fail = true;
    const limited = await post(body);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("13");
    expect(await limited.json()).toEqual({
      type: "error",
      error: { type: "rate_limit_error", message: "Rate limit reached" },
    });
  });
});

describe("console", () => {
  it("sends each new input once and stops at exit", async () => {
    const seen: string[] = [];
    const session: Pick<ClaudeSession, "runTurn"> = {
      runTurn: (text) => {
        seen.push(text);
        return Promise.resolve(`echo ${text}`);
      },
    };
    const answers = ["  ", "hello", "QUIT", "never"];
    const terminal: Terminal = {
      ask: () => {
        const next = answers.shift();
        return next === undefined
          ? Promise.reject(new InputClosedError("done"))
          : Promise.resolve(next);
      },
      close: () => {},
    };
    // chat() only calls runTurn, so a fake with just that method is enough.
    await chat(session as ClaudeSession, terminal);
    expect(seen).toEqual(["hello"]);
    expect(log.mock.calls.map((args) => args.join(" "))).toContain("Assistant: echo hello\n");
  });
});
