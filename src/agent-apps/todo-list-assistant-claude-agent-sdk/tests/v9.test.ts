/**
 * V9 offline checks: per-turn limits, error classes, the tool wrapper and the
 * console's explanation of failed model requests.
 */

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import type { SessionMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import { approvalCallback, type AskHuman } from "../agent/approval.js";
import { endsWithAnswer, newConversation } from "../agent/conversations.js";
import { TodoDrafts } from "../agent/drafts.js";
import { InputError, StorageError } from "../agent/errors.js";
import { TodoInputError, TodoStorageError, loadTodos } from "../agent/memory.js";
import { startModelBridge } from "../agent/model/index.js";
import { TurnFailed, TurnStopped, buildOptions, type ClaudeSession } from "../agent/runtime.js";
import { ToolBatches, batchRules } from "../agent/tool-batches.js";
import { ToolHistory } from "../agent/tool-history.js";
import { TOOL_LIMIT_MESSAGE, TurnControl } from "../agent/turn-control.js";
import {
  TURN_LIMITS,
  todoDraftsDatabase,
  todosDatabase,
  toolHistoryDatabase,
  type AppConfig,
  type ModelConfig,
} from "../config/index.js";
import { chat, describeApiError } from "../console.js";
import { InputClosedError, type Terminal } from "../terminal.js";
import { connectTools, testServices } from "./services.js";

const log = vi.spyOn(console, "log").mockImplementation(() => {});
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
  log.mockClear();
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "claude-limits-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const INPUT_ERROR =
  "Tool input is invalid. Check the arguments before calling again, or explain the issue to the user. Details: ";
const END_TURN = { "claude/endTurn": true };

describe("the tool-call allowance", () => {
  it("admits or refuses each batch whole and resets for a new input", () => {
    const batches = new ToolBatches();
    const turn = new TurnControl(batches, 4);
    batches.record([
      { id: "a", name: "x" },
      { id: "b", name: "x" },
      { id: "c", name: "x" },
    ]);
    batches.record([
      { id: "d", name: "x" },
      { id: "e", name: "x" },
    ]);
    expect(turn.admits("b")).toBe(true);
    // The verdict is per batch: asking again or about a sibling does not count twice.
    expect(turn.admits("a")).toBe(true);
    expect(turn.admits("c")).toBe(true);
    expect(turn.admits("d")).toBe(false);
    expect(turn.admits("e")).toBe(false);
    expect(turn.takeStop()).toEqual({
      message:
        "This batch exceeds the remaining tool-call budget (3/4 used; 2 requested). No tools in this batch were executed. Earlier completed work was kept. Send a new message to continue.",
      endsChat: false,
    });
    expect(turn.takeStop()).toBeUndefined();
    // An unknown call is a batch of one.
    expect(turn.admits("z")).toBe(true);
    expect(turn.admits("y")).toBe(false);
    turn.startTurn();
    expect(turn.pendingStop).toBeUndefined();
    expect(turn.admits("y")).toBe(true);
  });

  it("keeps the first stop of a turn", () => {
    const turn = new TurnControl(new ToolBatches(), 8);
    turn.stop({ message: "first", endsChat: true });
    turn.stop({ message: "second", endsChat: false });
    expect(turn.takeStop()).toEqual({ message: "first", endsChat: true });
  });

  it("uses Python's limits and passes the model-call limit to Claude Code", () => {
    expect(TURN_LIMITS).toEqual({ maxModelCalls: 6, maxToolCalls: 8 });
    const config: AppConfig = {
      dataDir: tempDir(),
      model: {} as ModelConfig,
      summary: { triggerTokens: 500 },
      mcp: { servers: {} },
    };
    const options = buildOptions(
      config,
      { url: "http://127.0.0.1:1", token: "t", close: async () => {} },
      newConversation("x"),
      testServices(config),
    );
    expect(options.maxTurns).toBe(6);
  });
});

describe("batch rules before approval", () => {
  function setup(maxToolCalls: number) {
    const dataDir = tempDir();
    const batches = new ToolBatches();
    const drafts = new TodoDrafts(todoDraftsDatabase({ dataDir }), "c");
    const history = new ToolHistory(toolHistoryDatabase({ dataDir }), "c");
    const turn = new TurnControl(batches, maxToolCalls);
    const askHuman = vi.fn<AskHuman>(() => Promise.resolve("approve"));
    const callback = approvalCallback(
      askHuman,
      history,
      batchRules(batches, drafts, history, turn),
    );
    const fire = (id: string, name: string) =>
      callback(
        name,
        {},
        {
          signal: new AbortController().signal,
          toolUseID: id,
          requestId: "r",
          mcpServer: { name: "todo", source: "sdk" },
        },
      );
    return { batches, drafts, history, turn, askHuman, fire };
  }

  it("lets an over-limit call through without asking, for its tool wrapper to refuse", async () => {
    const { batches, turn, askHuman, fire } = setup(1);
    batches.record([
      { id: "d1", name: "mcp__todo__delete_todo" },
      { id: "d2", name: "mcp__todo__delete_todo" },
    ]);
    expect(await fire("d1", "mcp__todo__delete_todo")).toEqual({
      behavior: "allow",
      updatedInput: {},
    });
    expect(askHuman).not.toHaveBeenCalled();
    expect(turn.admits("d1")).toBe(false);
  });

  it("checks the limit before the draft rule, and clears the older draft either way", async () => {
    const { batches, drafts, history, fire } = setup(1);
    drafts.save({ todos: [{ project: "Python", minutes: 30, date: "2026-11-09" }] });
    batches.record([
      { id: "s1", name: "mcp__todo__save_todo" },
      { id: "g1", name: "mcp__todo__generate_todo_draft" },
    ]);
    expect(await fire("s1", "mcp__todo__save_todo")).toMatchObject({ behavior: "allow" });
    expect(drafts.load()).toBeNull();
    // The wrapper, not the rules, records the refused calls of an over-limit batch.
    expect(history.load()).toEqual([]);
  });

  it("still refuses a mixed draft batch within the limit", async () => {
    const { batches, fire } = setup(8);
    batches.record([
      { id: "s1", name: "mcp__todo__save_todo" },
      { id: "g1", name: "mcp__todo__generate_todo_draft" },
    ]);
    expect(await fire("s1", "mcp__todo__save_todo")).toMatchObject({ behavior: "deny" });
  });
});

describe("the tool wrapper", () => {
  async function tools(maxToolCalls = 8) {
    const dataDir = tempDir();
    const batches = new ToolBatches();
    const services = testServices({ dataDir }, { batches, maxToolCalls });
    const client = await connectTools(services.toolServer);
    cleanups.push(() => client.close());
    return { dataDir, batches, turn: services.turn, call: client.call };
  }

  it("returns input errors with Python's prefix", async () => {
    const { call } = await tools();
    expect(await call("calculate", { a: 1, b: 0, operation: "divide" })).toEqual({
      content: [{ type: "text", text: `${INPUT_ERROR}The divisor must not be zero.` }],
      isError: true,
    });
    expect(await call("save_todo", { project: "Python", minutes: 0, date: "2026-11-04" })).toEqual({
      content: [
        {
          type: "text",
          text: `${INPUT_ERROR}Estimated duration must be an integer from 1 to 1440 minutes.`,
        },
      ],
      isError: true,
    });
    expect((await call("list_todos", { date: "tomorrow" })).content[0]!.text).toBe(
      `${INPUT_ERROR}The date filter must be a valid YYYY-MM-DD date.`,
    );
    expect(
      (
        await call("generate_todo_draft", {
          projects: ["Python", "English"],
          date: "2026-11-09",
          max_minutes: 1,
        })
      ).content[0]!.text,
    ).toBe(`${INPUT_ERROR}The budget must allow at least one minute per task.`);
    const output = log.mock.calls.map((args) => args.join(" ")).join("\n");
    expect(output).toContain("name=calculate, id=t1, status=error");
  });

  it("rejects minutes that are not integers before the tool runs", async () => {
    const { dataDir, call } = await tools();
    for (const minutes of [true, "30", 30.5]) {
      const result = await call("save_todo", { project: "Python", minutes, date: "2026-11-04" });
      expect(result.isError).toBe(true);
    }
    expect(loadTodos(todosDatabase({ dataDir }))).toEqual([]);
  });

  it("stops the turn and the chat on a database failure, and skips the rest of the batch", async () => {
    const { dataDir, turn, call } = await tools();
    mkdirSync(todosDatabase({ dataDir }));
    const failed = await call("list_todos", {}, "l1");
    expect(failed._meta).toEqual(END_TURN);
    expect(failed.isError).toBeUndefined();
    expect(failed.content[0]!.text).toMatch(
      /^Database operation failed\. Check the SQLite file or try again later\. Details: The todo database cannot be opened/,
    );
    const skipped = await call("calculate", { a: 1, b: 2, operation: "add" }, "c1");
    expect(skipped).toEqual({ content: failed.content, _meta: END_TURN });
    expect(log.mock.calls.flat().join("\n")).not.toContain("name=calculate");
    expect(turn.takeStop()).toEqual({ message: failed.content[0]!.text, endsChat: true });
  });

  it("refuses every call of a batch over the limit with Python's text and ends the turn", async () => {
    const { batches, turn, call } = await tools(2);
    batches.record([
      { id: "a", name: "mcp__todo__get_current_time" },
      { id: "b", name: "mcp__todo__get_current_time" },
      { id: "c", name: "mcp__todo__get_current_time" },
    ]);
    for (const id of ["a", "b", "c"]) {
      expect(await call("get_current_time", {}, id)).toEqual({
        content: [{ type: "text", text: TOOL_LIMIT_MESSAGE }],
        _meta: END_TURN,
      });
    }
    expect(log.mock.calls.flat().join("\n")).not.toContain("Tool call started");
    expect(turn.takeStop()?.message).toContain("(0/2 used; 3 requested)");
  });
});

describe("error classes", () => {
  it("separate correctable input from storage failures", () => {
    expect(new TodoInputError("x")).toBeInstanceOf(InputError);
    expect(new TodoStorageError("x")).toBeInstanceOf(StorageError);
    expect(new TodoStorageError("x")).not.toBeInstanceOf(InputError);
  });
});

describe("failed model requests", () => {
  it("are explained by status, as Python explains the SDK's errors", () => {
    expect(describeApiError(401)).toBe(
      "Authentication failed. Check GROQ_API_KEY in the agent-local .env.",
    );
    expect(describeApiError(403)).toContain("Permission denied.");
    expect(describeApiError(404)).toContain("Model or endpoint not found.");
    expect(describeApiError(400)).toContain("The provider rejected the request.");
    expect(describeApiError(422)).toContain("The provider rejected the request.");
    expect(describeApiError(429)).toContain("rate limit or quota");
    expect(describeApiError(504)).toContain("timed out");
    expect(describeApiError(502)).toContain("Could not connect");
    expect(describeApiError(503)).toBe(
      "The model provider reported a server error. Try again later.",
    );
    expect(describeApiError(418)).toBe(
      "The provider request failed with HTTP 418. Check its error details.",
    );
  });

  it("are reported by the bridge as 504 after a timeout and 502 without a connection", async () => {
    const hanging = createServer(() => {});
    await new Promise<void>((resolve) => hanging.listen(0, "127.0.0.1", resolve));
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          hanging.closeAllConnections();
          hanging.close(() => resolve());
        }),
    );
    const settings: ModelConfig = {
      apiKey: "gsk-test-not-real",
      model: "openai/gpt-oss-20b",
      baseUrl: `http://127.0.0.1:${(hanging.address() as AddressInfo).port}`,
      temperature: 0,
      timeoutMs: 200,
      maxRetries: 0,
    };
    const post = async (baseUrl: string) => {
      const bridge = await startModelBridge({ ...settings, baseUrl });
      cleanups.push(() => bridge.close());
      return fetch(`${bridge.url}/v1/messages`, {
        method: "POST",
        headers: { "x-api-key": bridge.token, "content-type": "application/json" },
        body: JSON.stringify({ model: settings.model, messages: [], max_tokens: 10 }),
      });
    };
    const timedOut = await post(settings.baseUrl);
    expect(timedOut.status).toBe(504);
    expect(JSON.stringify(await timedOut.json())).toContain("timed out after 200 ms");
    expect((await post("http://127.0.0.1:9")).status).toBe(502);
  });
});

describe("the console after a stop", () => {
  async function run(error: Error) {
    const session = { runTurn: () => Promise.reject(error) } as unknown as ClaudeSession;
    const answers = ["hello", "never asked"];
    const terminal: Terminal = {
      ask: () => {
        const next = answers.shift();
        return next === undefined
          ? Promise.reject(new InputClosedError("done"))
          : Promise.resolve(next);
      },
      close: () => {},
    };
    await chat(session, terminal);
    expect(answers).toEqual(["never asked"]);
    return log.mock.calls.map((args) => args.join(" "));
  }

  it("explains a failed model request and ends the chat", async () => {
    const output = await run(new TurnFailed("API Error: 401 Invalid API Key", 401));
    expect(output).toContain(
      "Assistant: This turn failed. Authentication failed. Check GROQ_API_KEY in the agent-local .env. Details: API Error: 401 Invalid API Key",
    );
  });

  it("prints a database stop and ends the chat", async () => {
    const output = await run(new TurnStopped("Database operation failed. Details: x"));
    expect(output).toContain("Assistant: Database operation failed. Details: x");
    expect(output).toContain(
      "Saved messages are kept. Choose this conversation again to continue.\n",
    );
  });
});

describe("a turn ended by the tool-call limit", () => {
  const refusal = (text: string, isError = false) =>
    ({
      type: "user",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "a",
            is_error: isError,
            content: [{ type: "text", text }],
          },
        ],
      },
    }) as unknown as SessionMessage;

  it("counts as finished", () => {
    expect(endsWithAnswer([refusal(TOOL_LIMIT_MESSAGE)])).toBe(true);
    expect(endsWithAnswer([refusal(TOOL_LIMIT_MESSAGE, true)])).toBe(false);
    expect(endsWithAnswer([refusal("12:00")])).toBe(false);
  });
});
