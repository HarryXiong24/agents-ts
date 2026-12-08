/**
 * Run the bundled Claude Code CLI through the Groq bridge against a loopback
 * mock of Groq. Opt in with TODO_TEST_CLAUDE_RUNTIME=1. It uses a temporary data
 * directory and a fake key, and sends nothing over the network.
 */

import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { getSessionMessages } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AskHuman, Decision } from "../agent/approval.js";
import {
  lastTurnFinished,
  listConversations,
  newConversation,
  type Selection,
} from "../agent/conversations.js";
import { ActiveSkills } from "../agent/active-skills.js";
import { McpStartupError } from "../agent/mcp.js";
import { loadSkills, type Skills } from "../agent/skills.js";
import { loadTodos, saveTodo } from "../agent/memory.js";
import { startModelBridge } from "../agent/model/index.js";
import type { ChatCompletionRequest } from "../agent/model/types.js";
import { claudeDraftGenerator } from "../agent/draft.js";
import {
  ClaudeSession,
  TurnFailed,
  TurnStopped,
  buildOptions,
  draftOptions,
} from "../agent/runtime.js";
import { Summarizer } from "../agent/summaries.js";
import { ToolBatches } from "../agent/tool-batches.js";
import { ToolHistory } from "../agent/tool-history.js";
import {
  todosDatabase,
  toolHistoryDatabase,
  prepareDirectories,
  workspace,
  SKILLS_DIR,
  activeSkillsDatabase,
  type AppConfig,
  type McpConfig,
} from "../config/index.js";
import { startMockGroq, type Reply } from "./mock-groq.js";
import { testServices } from "./services.js";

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
async function startRuntime(
  script: (body: ChatCompletionRequest) => Reply,
  triggerTokens = 500,
  mcp: McpConfig = { servers: {} },
  skills: Skills = new Map(),
) {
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
    summary: { triggerTokens },
    mcp,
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
  // As in main.ts: the bridge records each reply's batch for the draft request hook.
  const batches = new ToolBatches();
  const bridge = await startModelBridge(config.model, batches.record);
  cleanups.push(() => bridge.close());
  const open = (
    conversation: Selection,
    askHuman: AskHuman = () => Promise.resolve("reject"),
    limits: { maxTurns?: number; maxToolCalls?: number } = {},
  ): ClaudeSession => {
    const services = testServices(config, {
      conversationId: conversation.id,
      askHuman,
      batches,
      generateDraft: claudeDraftGenerator(draftOptions(config, bridge)),
      ...(limits.maxToolCalls === undefined ? {} : { maxToolCalls: limits.maxToolCalls }),
      mcp,
      skills,
    });
    const options = buildOptions(config, bridge, conversation, services);
    const session = new ClaudeSession(
      limits.maxTurns === undefined ? options : { ...options, maxTurns: limits.maxTurns },
      services.turn,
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

/** Save one todo for the first input, then answer; answer plainly afterwards. */
function saveThenAnswer(body: ChatCompletionRequest): Reply {
  if (body.messages.at(-1)?.role === "tool") {
    return { text: "Saved." };
  }
  if (currentInput(body).includes("Save a 60-minute Python todo")) {
    return {
      call: {
        name: "mcp__todo__save_todo",
        arguments: { project: "Python", minutes: 60, date: "2026-10-29" },
      },
    };
  }
  return { text: "You have one todo." };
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
      "mcp__todo__delete_todo",
      "mcp__todo__generate_todo_draft",
      "mcp__todo__get_current_time",
      "mcp__todo__get_tool_history",
      "mcp__todo__list_todos",
      "mcp__todo__save_todo",
    ]);
    expect(chats[0]!.body.model).toBe("openai/gpt-oss-20b");
    expect(chats[0]!.body.messages[0]).toMatchObject({ role: "system" });
    expect(JSON.stringify(chats[0]!.body.messages[0])).toContain("Todo List Assistant Agent");
    expect(chats[1]!.body.messages.at(-1)).toEqual({
      role: "tool",
      tool_call_id: "call_001_00",
      content: "315",
    });

    // A second input: Claude Code sends the earlier exchange again by itself.
    await session.runTurn("Thanks!");
    const latest = JSON.stringify(groq.requests.at(-1)!.body.messages);
    expect(latest).toContain("How many minutes are seven 45-minute tasks?");
    expect(latest).toContain("Thanks!");
  }, 60_000);

  it("saves a todo and shows the saved todos with each input", async () => {
    const { groq, config, session } = await startSession(saveThenAnswer);

    expect(await session.runTurn("Save a 60-minute Python todo for 2026-10-29.")).toBe("Saved.");
    const saved = [{ project: "Python", minutes: 60, date: "2026-10-29" }];
    expect(loadTodos(todosDatabase(config))).toEqual(saved);

    const chats = groq.requests.filter((request) => (request.body.tools ?? []).length > 0);
    // The UserPromptSubmit hook added the empty list next to the first input.
    expect(currentInput(chats[0]!.body)).toContain("# Current todo list");
    expect(currentInput(chats[0]!.body)).toContain("[]");
    // The tool result reports the save and lists the todos after it.
    const result = chats[1]!.body.messages.at(-1)!;
    expect(result.role).toBe("tool");
    expect(result.content).toContain(
      "Saved todo: Python, estimated 60 minutes, scheduled for 2026-10-29.",
    );
    expect(result.content).toContain('"project": "Python"');
    expect(log.mock.calls.flat()).toContain(
      "Tool: Saved todo: Python, estimated 60 minutes, scheduled for 2026-10-29.",
    );

    // The next input is sent with the list read from the file again.
    expect(await session.runTurn("What todos do I have?")).toBe("You have one todo.");
    const latest = currentInput(groq.requests.at(-1)!.body);
    expect(latest).toContain("What todos do I have?");
    expect(latest).toContain("# Current todo list");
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
    const conversation = newConversation("todos");
    const first = open(conversation);
    const failure = first.runTurn("Save a 60-minute Python todo for 2026-10-29.");
    await expect(failure).rejects.toThrow(TurnFailed);
    await expect(failure).rejects.toThrow("API Error: 400");
    await first.close();

    // The save committed before the failure; the transcript stops before an answer.
    expect(loadTodos(todosDatabase(config))).toHaveLength(1);
    expect(await lastTurnFinished(conversation.id, workspace(config))).toBe(false);

    failAfterTool = false;
    const resumed = open({ ...conversation, saved: true });
    expect(await resumed.runTurn("Did that work?")).toBe("You have one todo.");
    // The saved tool result went back to the model; the save itself ran once.
    const messages = groq.requests.at(-1)!.body.messages;
    expect(messages.some((message) => message.role === "tool")).toBe(true);
    expect(
      log.mock.calls.flat().filter((line) => String(line).startsWith("Tool: Saved todo")),
    ).toHaveLength(1);
    await resumed.close();
    expect(await lastTurnFinished(conversation.id, workspace(config))).toBe(true);
  }, 90_000);

  it("summarizes older turns with /compact, continues and resumes from the summary", async () => {
    const { groq, config, open } = await startRuntime(summaryOrAnswer(), 60);
    const conversation = newConversation("long");
    const session = open(conversation);
    const summarizer = new Summarizer(config.summary, conversation.id, workspace(config));
    const inputs = [
      "My goal is to learn Python decorators this month.",
      "I prefer short daily sessions in the evening.",
      "Next week I travel, so keep that week light.",
    ];
    for (const text of inputs) {
      // Below three finished turns nothing is summarized, however long the text.
      expect(await summarizer.summarizeIfDue(session, text)).toBe(false);
      await session.runTurn(text);
    }

    expect(await summarizer.summarizeIfDue(session, "What is my goal?")).toBe(true);
    // Claude Code asked the model for the summary, with our rules added.
    const request = groq.requests.find((item) => isSummaryRequest(item.body))!;
    expect(JSON.stringify(request.body.messages)).toContain("not their source of truth");
    expect(JSON.stringify(request.body.messages)).toContain(inputs[0]);

    expect(await session.runTurn("What is my goal?")).toBe("Answer 4.");
    const after = JSON.stringify(groq.requests.at(-1)!.body.messages);
    expect(after).toContain("SUMMARY: learn decorators");
    expect(after).not.toContain(inputs[0]);
    // Claude Code keeps the latest answer before the summary verbatim.
    expect(after).toContain("Answer 3.");
    // After the summary the transcript starts again with fewer finished turns.
    const saved = await getSessionMessages(conversation.id, { dir: workspace(config) });
    expect(JSON.stringify(saved)).not.toContain(inputs[0]);
    expect(await summarizer.summarizeIfDue(session, "And then?")).toBe(false);
    await session.close();

    // A new process resumes from the summary, not from the old messages.
    const resumed = open({ ...conversation, saved: true });
    await resumed.runTurn("Remind me.");
    const latest = JSON.stringify(groq.requests.at(-1)!.body.messages);
    expect(latest).toContain("SUMMARY: learn decorators");
    expect(latest).not.toContain(inputs[0]);
  }, 120_000);

  it("reports a failed summary and keeps the saved messages", async () => {
    const { config, open } = await startRuntime(
      (body) => (isSummaryRequest(body) ? { status: 400, message: "boom" } : { text: "Ok." }),
      1,
    );
    const conversation = newConversation("failing");
    const session = open(conversation);
    for (const text of ["one", "two", "three"]) {
      await session.runTurn(text);
    }
    const summarizer = new Summarizer(config.summary, conversation.id, workspace(config));
    await expect(summarizer.summarizeIfDue(session, "four")).rejects.toThrow(
      "The conversation summary failed",
    );
    await session.close();
    const saved = JSON.stringify(
      await getSessionMessages(conversation.id, { dir: workspace(config) }),
    );
    for (const text of ["one", "two", "three"]) {
      expect(saved).toContain(`"content":"${text}"`);
    }
  }, 90_000);

  it("records tool calls through hooks and reads them back in a later step", async () => {
    const { groq, config, open } = await startRuntime(
      plannedCalls({
        "Save and show history": [SAVE_PYTHON, LOOKUP],
        "Divide by zero": [
          { name: "mcp__todo__calculate", arguments: { a: 1, b: 0, operation: "divide" } },
        ],
        "Show history": [LOOKUP],
      }),
    );
    const conversation = newConversation("history");
    const history = new ToolHistory(toolHistoryDatabase(config), conversation.id);
    const session = open(conversation);

    // The lookup comes after the save in the same input and already sees it:
    // the PostToolUse hook ran before Claude Code asked the model again.
    await session.runTurn("Save and show history");
    const first = lookupResult(groq.requests.at(-1)!.body);
    expect(first).toEqual([
      expect.objectContaining({
        tool_name: "save_todo",
        tool_args: { project: "Python", minutes: 60, date: "2026-10-29" },
      }),
    ]);
    expect(first[0]!.result).toContain("Saved todo: Python, estimated 60 minutes");

    // A failed call goes through PostToolUseFailure and is recorded with its error.
    await session.runTurn("Divide by zero");
    await session.runTurn("Show history");
    const second = lookupResult(groq.requests.at(-1)!.body);
    expect(second.map((record) => record.tool_name)).toEqual(["save_todo", "calculate"]);
    expect(second[1]!.result).toBe(
      "Tool input is invalid. Check the arguments before calling again, or explain the issue to the user. Details: The divisor must not be zero.",
    );
    // Lookups are not recorded.
    expect(history.load()).toHaveLength(2);
    await session.close();

    // A new process for the same conversation reads the same records.
    const resumed = open({ ...conversation, saved: true });
    await resumed.runTurn("Show history");
    expect(lookupResult(groq.requests.at(-1)!.body)).toHaveLength(2);
    await resumed.close();

    // Another conversation has its own, empty history.
    await open(newConversation("other")).runTurn("Show history");
    expect(lookupResult(groq.requests.at(-1)!.body)).toEqual([]);
  }, 120_000);

  it("keeps tool records when older turns are summarized", async () => {
    const { groq, config, open } = await startRuntime(
      plannedCalls({ "Save the Python todo": [SAVE_PYTHON], "Show history": [LOOKUP] }),
      1,
    );
    const conversation = newConversation("summarized");
    const session = open(conversation);
    for (const text of ["Save the Python todo", "two", "three"]) {
      await session.runTurn(text);
    }
    const summarizer = new Summarizer(config.summary, conversation.id, workspace(config));
    expect(await summarizer.summarizeIfDue(session, "Show history")).toBe(true);

    await session.runTurn("Show history");
    const messages = groq.requests.at(-1)!.body.messages;
    // The save's messages were replaced by the summary; its record was not.
    expect(JSON.stringify(messages)).not.toContain("Save the Python todo");
    expect(lookupResult(groq.requests.at(-1)!.body)).toEqual([
      expect.objectContaining({ tool_name: "save_todo" }),
    ]);
  }, 120_000);

  it("asks before a deletion, runs it only after approval and records a rejection", async () => {
    const remove: Call = {
      name: "mcp__todo__delete_todo",
      arguments: { project: "Python", date: "2026-10-29" },
    };
    const divide: Call = {
      name: "mcp__todo__calculate",
      arguments: { a: 1, b: 0, operation: "divide" },
    };
    const { groq, config, open } = await startRuntime(
      plannedCalls({ "Delete the Python todo": [remove], "Divide by zero": [divide] }),
    );
    const decisions: Decision[] = ["approve", "reject"];
    const askHuman: AskHuman = (request) => {
      console.log(`ASKED ${request.toolName} ${request.toolUseId}`);
      return Promise.resolve(decisions.shift()!);
    };
    const conversation = newConversation("approval");
    const history = new ToolHistory(toolHistoryDatabase(config), conversation.id);
    const session = open(conversation, askHuman);
    const lines = () => log.mock.calls.map((args) => args.join(" "));
    log.mockClear();

    // Approved: the human is asked first, then the handler runs inside the observer.
    saveTodo(todosDatabase(config), "Python", 60, "2026-10-29");
    await session.runTurn("Delete the Python todo");
    expect(loadTodos(todosDatabase(config))).toEqual([]);
    const asked = lines().findIndex((line) => line.startsWith("ASKED delete_todo call_"));
    const started = lines().findIndex((line) =>
      line.startsWith("Tool call started: name=delete_todo, id=call_"),
    );
    expect(asked).toBeGreaterThanOrEqual(0);
    expect(started).toBeGreaterThan(asked);
    expect(lines()).toContainEqual(
      expect.stringMatching(
        /^Tool call finished: name=delete_todo, id=call_\d+_\d+, status=success, elapsed=\d+\.\d{3}s$/,
      ),
    );

    // Rejected: the todo stays, the handler never runs and the model reads the refusal.
    saveTodo(todosDatabase(config), "Python", 60, "2026-10-29");
    await session.runTurn("Delete the Python todo");
    expect(loadTodos(todosDatabase(config))).toHaveLength(1);
    expect(
      lines().filter((line) => line.startsWith("Tool call started: name=delete_todo")),
    ).toHaveLength(1);
    const refusal = groq.requests.at(-1)!.body.messages.at(-1)!;
    expect(refusal.role).toBe("tool");
    expect(String(refusal.content)).toContain(
      "The user rejected this tool call. It was not executed.",
    );

    // Pre-approved tools are never asked about; a failed call is observed as an error.
    await session.runTurn("Divide by zero");
    expect(lines().filter((line) => line.startsWith("ASKED"))).toHaveLength(2);
    expect(lines()).toContainEqual(
      expect.stringMatching(/^Tool call finished: name=calculate, .*status=error/),
    );

    expect(history.load().map((record) => [record.tool_name, record.result.slice(0, 22)])).toEqual([
      ["delete_todo", "Deleted todo: Python, "],
      ["delete_todo", "The user rejected this"],
      ["calculate", "Tool input is invalid."],
    ]);
  }, 120_000);

  it("stops the turn without deleting when the human leaves at the prompt", async () => {
    const remove: Call = {
      name: "mcp__todo__delete_todo",
      arguments: { project: "Python", date: "2026-10-29" },
    };
    const { config, open } = await startRuntime(
      plannedCalls({ "Delete the Python todo": [remove] }),
    );
    saveTodo(todosDatabase(config), "Python", 60, "2026-10-29");
    const conversation = newConversation("left");
    const session = open(conversation, () => Promise.resolve("exit"));
    await expect(session.runTurn("Delete the Python todo")).rejects.toThrow(TurnFailed);
    expect(loadTodos(todosDatabase(config))).toHaveLength(1);
    await session.close();
    // The transcript ends without an answer, so the next start reports an unfinished turn.
    expect(await lastTurnFinished(conversation.id, workspace(config))).toBe(false);
  }, 90_000);

  it("generates a draft in a separate structured query and ends the turn with it", async () => {
    let output: Record<string, unknown> = {
      todos: [
        { project: "Python", minutes: 50, date: "2026-11-09" },
        { project: "English", minutes: 40, date: "2026-11-09" },
      ],
    };
    const { groq, config, open } = await startRuntime((body) => {
      if (isDraftQuery(body)) {
        return { call: { name: "StructuredOutput", arguments: output } };
      }
      const last = body.messages.at(-1);
      if (last?.role === "user" && currentInput(body).includes("Propose")) {
        return { call: DRAFT_REQUEST };
      }
      return { text: last?.role === "tool" ? "After a tool." : "Plain answer." };
    });
    const conversation = newConversation("draft");
    const session = open(conversation);

    const reply = await session.runTurn("Propose Python and English on 2026-11-09 in 90 minutes");
    expect(reply).toBe(
      [
        "Todo draft for 2026-11-09:",
        "- Python: 50 minutes",
        "- English: 40 minutes",
        "Total: 90 / 90 minutes.",
        "Not saved. Ask to save this draft if you want to keep it.",
      ].join("\n"),
    );
    // One structured query with the draft prompt, the schema and the request as data.
    const queries = groq.requests.filter((request) => isDraftQuery(request.body));
    expect(queries).toHaveLength(1);
    const query = JSON.stringify(queries[0]!.body.messages);
    expect(query).toContain("# Generate a todo arrangement draft");
    expect(query).toContain("JSON Schema:");
    expect(query).toContain(JSON.stringify(DRAFT_REQUEST.arguments).replaceAll('"', '\\"'));
    expect(queries[0]!.body.tools?.map((item) => item.function.name)).toEqual(["StructuredOutput"]);
    // The tool ended the turn: the model was not asked to reword the draft.
    expect(groq.requests.some((request) => request.body.messages.at(-1)?.role === "tool")).toBe(
      false,
    );
    expect(loadTodos(todosDatabase(config))).toEqual([]);
    expect(await lastTurnFinished(conversation.id, workspace(config))).toBe(true);

    // The next input carries the draft apart from the saved todos.
    await session.runTurn("What did you propose?");
    const context = JSON.stringify(groq.requests.at(-1)!.body.messages.at(-1));
    expect(context).toContain("# Latest validated proposal");
    expect(context).toContain('{\\"project\\":\\"Python\\",\\"minutes\\":50');

    // A replacement that breaks the budget is explained and clears the older draft.
    output = {
      todos: [
        { project: "Python", minutes: 70, date: "2026-11-09" },
        { project: "English", minutes: 30, date: "2026-11-09" },
      ],
    };
    expect(await session.runTurn("Propose them again")).toBe(
      "Could not create a valid draft. Draft generation did not save any todos. " +
        "Details: The draft totals 100 minutes, exceeding the 90-minute budget.",
    );
    await session.runTurn("And now?");
    expect(JSON.stringify(groq.requests.at(-1)!.body.messages.at(-1))).toContain(
      "There is no active validated draft.",
    );

    // An output the schema rejects is not repaired: one structured request, no retry.
    output = { todos: "Python 50, English 40" };
    const before = groq.requests.filter((request) => isDraftQuery(request.body)).length;
    expect(await session.runTurn("Propose once more")).toContain(
      "The model output did not match the TodoDraft schema.",
    );
    expect(groq.requests.filter((request) => isDraftQuery(request.body))).toHaveLength(before + 1);
  }, 120_000);

  it("denies every call of a batch that mixes a draft request with a save", async () => {
    const save: Call = {
      name: "mcp__todo__save_todo",
      arguments: { project: "Python", minutes: 50, date: "2026-11-09" },
    };
    const { groq, config, open } = await startRuntime((body) => {
      if (isDraftQuery(body)) {
        return { status: 500, message: "The draft query must not run." };
      }
      const last = body.messages.at(-1);
      return last?.role === "user"
        ? { calls: [save, DRAFT_REQUEST] }
        : { text: "Nothing was run." };
    });
    const conversation = newConversation("mixed");
    const history = new ToolHistory(toolHistoryDatabase(config), conversation.id);
    const session = open(conversation);

    saveTodo(todosDatabase(config), "Old", 10, "2026-11-01");
    expect(await session.runTurn("Propose and save Python")).toBe("Nothing was run.");
    // The save never ran, and the draft query was never made.
    expect(loadTodos(todosDatabase(config))).toEqual([
      { project: "Old", minutes: 10, date: "2026-11-01" },
    ]);
    expect(groq.requests.some((request) => isDraftQuery(request.body))).toBe(false);
    // Every call, the save first, was refused with the explanation.
    const results = Object.fromEntries(
      groq.requests
        .at(-1)!
        .body.messages.filter((message) => message.role === "tool")
        .map((message) => [message.tool_call_id, String(message.content)]),
    );
    const refusal =
      "Call generate_todo_draft alone in its batch. No tools in this batch were executed.";
    expect(results).toEqual({
      call_001_00: expect.stringContaining(refusal) as string,
      call_001_01: expect.stringContaining(refusal) as string,
    });
    // Both calls reached the permission step and were refused and recorded.
    expect(history.load().map((record) => [record.tool_name, record.result])).toEqual([
      ["save_todo", refusal],
      ["generate_todo_draft", refusal],
    ]);
  }, 120_000);

  it("stops an input at the model-call limit after running the last request's tools", async () => {
    let requests = 0;
    const { config, open } = await startRuntime((body) => {
      if (!body.tools?.length) {
        return { text: "Title" };
      }
      requests += 1;
      return {
        call: {
          name: "mcp__todo__save_todo",
          arguments: { project: `Task ${requests}`, minutes: 10, date: "2026-11-04" },
        },
      };
    });
    const session = open(newConversation("limit"), undefined, { maxTurns: 2 });
    expect(await session.runTurn("Keep saving")).toBe(
      "This turn reached the model-call limit (2). Completed tool results and saved todos were kept. Send a new message to continue.",
    );
    expect(requests).toBe(2);
    // The second request's call ran before Claude Code stopped.
    expect(loadTodos(todosDatabase(config)).map((todo) => todo.project)).toEqual([
      "Task 1",
      "Task 2",
    ]);
    // A new input has a new allowance.
    requests = 0;
    await session.runTurn("Again");
    expect(requests).toBe(2);
  });

  it("refuses a whole batch over the tool-call limit and ends the turn without a model call", async () => {
    const time = { name: "mcp__todo__get_current_time", arguments: {} };
    let requests = 0;
    const { groq, config, open } = await startRuntime((body) => {
      if (!body.tools?.length) {
        return { text: "Title" };
      }
      requests += 1;
      if (body.messages.at(-1)?.role !== "tool") {
        return { calls: [time, time] };
      }
      return { calls: [time, time, time] };
    });
    const conversation = newConversation("tools");
    const session = open(conversation, undefined, { maxToolCalls: 4 });
    expect(await session.runTurn("What time is it?")).toBe(
      "This batch exceeds the remaining tool-call budget (2/4 used; 3 requested). No tools in this batch were executed. Earlier completed work was kept. Send a new message to continue.",
    );
    expect(requests).toBe(2);
    // The refusal ends the turn on purpose; a restart does not call it unfinished.
    expect(await lastTurnFinished(conversation.id, workspace(config))).toBe(true);
    const refused = groq.requests.length;
    // The next input starts a new allowance; its first batch runs.
    requests = 0;
    await session.runTurn("And now?");
    const firstOfNext = groq.requests[refused]!.body;
    expect(
      firstOfNext.messages.filter((message) => message.role === "tool").at(-1)?.content,
    ).toContain("Not executed: this batch exceeds the turn's tool-call limit.");
    expect(requests).toBe(2);
  });

  it("returns an input error to the model with Python's prefix", async () => {
    const { groq, session } = await startSession((body) =>
      body.messages.at(-1)?.role === "tool"
        ? { text: "Cannot divide by zero." }
        : {
            call: { name: "mcp__todo__calculate", arguments: { a: 1, b: 0, operation: "divide" } },
          },
    );
    expect(await session.runTurn("1 / 0?")).toBe("Cannot divide by zero.");
    const result = groq.requests.at(-1)!.body.messages.at(-1)!;
    // The bridge marks a failed tool result with "Error: " for Groq.
    expect(result.content).toBe(
      "Error: Tool input is invalid. Check the arguments before calling again, or explain the issue to the user. Details: The divisor must not be zero.",
    );
  });

  it("stops the turn and the chat on a database failure, without another model call", async () => {
    let requests = 0;
    const { config, open } = await startRuntime((body) => {
      if (!body.tools?.length) {
        return { text: "Title" };
      }
      requests += 1;
      return {
        calls: [
          { name: "mcp__todo__list_todos", arguments: {} },
          { name: "mcp__todo__get_current_time", arguments: {} },
        ],
      };
    });
    const session = open(newConversation("broken"));
    rmSync(todosDatabase(config), { force: true });
    mkdirSync(todosDatabase(config));
    await expect(session.runTurn("List my todos")).rejects.toThrow(TurnStopped);
    expect(requests).toBe(1);
    const output = log.mock.calls.map((args) => args.join(" ")).join("\n");
    // The second call of the batch did not run.
    expect(output).not.toContain("name=get_current_time");
  });

  it("explains a failed model request by its status", async () => {
    const { session } = await startSession((body) =>
      body.tools?.length ? { status: 401, message: "Invalid API Key" } : { text: "Title" },
    );
    const failure = await session.runTurn("Hi").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(TurnFailed);
    expect((failure as TurnFailed).apiStatus).toBe(401);
  });

  /** Start a stdio MCP server from this repository's tsx, wherever Claude Code runs. */
  const TSX = import.meta.resolve("tsx");
  const external = (file: string, settings: Record<string, unknown> = {}) => ({
    transport: "stdio" as const,
    command: process.execPath,
    args: ["--import", TSX, path.resolve(import.meta.dirname, file)],
    require_approval: true,
    timeout: 30,
    ...settings,
  });

  it("offers an external server's tools and returns their results", async () => {
    const pomodoro = external("../mcp-servers/pomodoro.ts", { require_approval: false });
    const { groq, config, open } = await startRuntime(
      plannedCalls({
        Split: [{ name: "mcp__pomodoro__plan_pomodoros", arguments: { minutes: 70 } }],
      }),
      500,
      { servers: { pomodoro } },
    );
    const conversation = newConversation("mcp");
    const session = open(conversation);
    expect(await session.startMcpServers(config)).toEqual(["mcp__pomodoro__plan_pomodoros"]);
    expect(await session.runTurn("Split 70 minutes into pomodoros")).toBe("Done.");
    const first = groq.requests.find((request) => request.body.tools?.length)!.body;
    expect(first.tools!.map((item) => item.function.name)).toContain(
      "mcp__pomodoro__plan_pomodoros",
    );
    expect(JSON.stringify(first.messages[0])).toContain("# External MCP tools");
    expect(groq.requests.at(-1)!.body.messages.at(-1)).toMatchObject({
      role: "tool",
      content:
        "3 focus blocks (25, 25, 20 minutes) with 2 breaks of 5 minutes; 80 minutes including breaks.",
    });
    const output = log.mock.calls.map((args) => args.join(" "));
    expect(output).toContainEqual(
      expect.stringMatching(
        /^Tool call finished: name=mcp__pomodoro__plan_pomodoros, id=call_\d+_\d+, status=success/,
      ),
    );
    const history = new ToolHistory(toolHistoryDatabase(config), conversation.id);
    expect(history.load().map((record) => record.tool_name)).toEqual([
      "mcp__pomodoro__plan_pomodoros",
    ]);
  }, 120_000);

  it("hides tools outside the allowlist, asks before others and keeps the bridge token", async () => {
    const fixture = external("mcp-fixture.ts", { tools: ["env_value", "fail"] });
    const { groq, config, open } = await startRuntime(
      plannedCalls({
        token: [{ name: "mcp__fixture__env_value", arguments: { name: "ANTHROPIC_API_KEY" } }],
        hidden: [{ name: "mcp__fixture__wait", arguments: { ms: 1 } }],
        failing: [{ name: "mcp__fixture__fail", arguments: {} }],
      }),
      500,
      { servers: { fixture } },
    );
    const asked: string[] = [];
    const session = open(newConversation("allowlist"), (request) => {
      asked.push(request.toolName);
      return Promise.resolve("approve");
    });
    expect(await session.startMcpServers(config)).toEqual([
      "mcp__fixture__env_value",
      "mcp__fixture__fail",
    ]);
    await session.runTurn("Read the token");
    const offered = groq.requests.find((request) => request.body.tools?.length)!.body.tools!;
    expect(offered.map((item) => item.function.name)).not.toContain("mcp__fixture__wait");
    expect(asked).toEqual(["mcp__fixture__env_value"]);
    // The server inherits Claude Code's environment, but not the bridge's token.
    expect(groq.requests.at(-1)!.body.messages.at(-1)!.content).toBe('""');

    await session.runTurn("Call the hidden tool");
    expect(String(groq.requests.at(-1)!.body.messages.at(-1)!.content)).toContain(
      "No such tool available: mcp__fixture__wait",
    );
    // A hidden tool is refused before the permission step.
    expect(asked).toHaveLength(1);

    await session.runTurn("Call the failing tool");
    expect(groq.requests.at(-1)!.body.messages.at(-1)!.content).toBe("Error: fixture failure");
  }, 120_000);

  it("refuses an external batch over the tool-call limit and ends the turn", async () => {
    const fixture = external("mcp-fixture.ts", { require_approval: false });
    const call = { name: "mcp__fixture__env_value", arguments: { name: "HOME" } };
    let requests = 0;
    const { config, open } = await startRuntime(
      (body) => {
        if (!body.tools?.length) {
          return { text: "Title" };
        }
        requests += 1;
        return { calls: [call, call] };
      },
      500,
      { servers: { fixture } },
    );
    const conversation = newConversation("limit");
    const session = open(conversation, undefined, { maxToolCalls: 1 });
    await session.startMcpServers(config);
    expect(await session.runTurn("Read HOME twice")).toBe(
      "This batch exceeds the remaining tool-call budget (0/1 used; 2 requested). No tools in this batch were executed. Earlier completed work was kept. Send a new message to continue.",
    );
    expect(requests).toBe(1);
    expect(log.mock.calls.flat().join("\n")).not.toContain("Tool call started");
    // Claude Code writes its own refusals for the interrupted calls, so after a
    // restart this turn is offered as unfinished.
    const saved = await getSessionMessages(conversation.id, { dir: workspace(config) });
    expect(saved.at(-1)!.message).toMatchObject({
      content: [{ type: "text", text: "[Request interrupted by user for tool use]" }],
    });
    expect(await lastTurnFinished(conversation.id, workspace(config))).toBe(false);
    // A new input has a new allowance and a new model request.
    expect(await session.runTurn("Again")).toContain("(0/1 used; 2 requested)");
    expect(requests).toBe(2);
  }, 120_000);

  it("stops startup when a server cannot start or lacks a listed tool", async () => {
    const broken = {
      transport: "stdio" as const,
      command: "/nonexistent/mcp-server",
      args: [],
      require_approval: true,
      timeout: 10,
    };
    const first = await startRuntime(() => ({ text: "x" }), 500, { servers: { broken } });
    await expect(
      first.open(newConversation("broken")).startMcpServers(first.config),
    ).rejects.toThrow("Could not start MCP server 'broken'");
    const fixture = external("mcp-fixture.ts", { tools: ["missing"] });
    const second = await startRuntime(() => ({ text: "x" }), 500, { servers: { fixture } });
    await expect(
      second.open(newConversation("missing")).startMcpServers(second.config),
    ).rejects.toThrow(new McpStartupError("MCP server 'fixture' has no tools named: missing."));
  }, 120_000);

  it("loads a skill with Claude Code's Skill tool and reads its reference file", async () => {
    const { groq, config, open } = await startRuntime(
      plannedCalls({
        "STUDY-REQUEST": [
          { name: "Skill", arguments: { skill: "todo:study-plan" } },
          {
            name: "mcp__todo__read_skill_file",
            arguments: { name: "study-plan", path: "references/session-guide.md" },
          },
        ],
      }),
      500,
      { servers: {} },
      loadSkills(SKILLS_DIR),
    );
    const conversation = newConversation("skills");
    const session = open(conversation);
    expect(await session.runTurn("STUDY-REQUEST: plan Python study tomorrow")).toBe("Done.");

    const [first, afterLoad, afterRead] = groq.requests
      .map((request) => request.body)
      .filter((body) => body.tools?.length);
    expect(first!.tools!.map((item) => item.function.name)).toEqual(
      expect.arrayContaining(["Skill", "mcp__todo__read_skill_file"]),
    );
    expect(String(first!.messages[0]!.content)).toContain(
      "# Skills\n\nSkills are application-provided",
    );
    // Claude Code lists only the plugin's skills, not its own bundled ones.
    const listing = JSON.stringify(first!.messages);
    expect(listing).toContain("- todo:study-plan: Turn a learning goal");
    expect(listing).toContain("- todo:todo-cleanup: Review saved todos");
    expect(listing).not.toContain("dataviz");
    // The load's result, then the instructions as their own message.
    expect(afterLoad!.messages.slice(-2)).toMatchObject([
      { role: "tool", content: "Launching skill: todo:study-plan" },
      { role: "user", content: expect.stringContaining("# Study plan\n\n## Inputs") },
    ]);
    expect(String(afterRead!.messages.at(-1)!.content)).toContain("# Session count guide");

    const output = log.mock.calls.map((args) => args.join(" "));
    expect(output).toContain("Tool: Loaded skill study-plan.");
    expect(output).toContainEqual(
      expect.stringMatching(/^Tool call finished: name=Skill, id=call_\d+_\d+, status=success/),
    );
    const history = new ToolHistory(toolHistoryDatabase(config), conversation.id);
    expect(history.load().map((record) => [record.tool_name, record.result.slice(0, 32)])).toEqual([
      ["Skill", "Launching skill: todo:study-plan"],
      ["read_skill_file", "# Session count guide\n\nChoose th"],
    ]);
    expect(new ActiveSkills(activeSkillsDatabase(config), conversation.id).load()).toEqual([
      "study-plan",
    ]);

    // After a summary Claude Code adds the loaded skill's instructions again.
    await session.compact("Keep the plan.");
    await session.runTurn("And now?");
    const resumed = JSON.stringify(groq.requests.at(-1)!.body.messages);
    expect(resumed).toContain("SUMMARY: a todo was saved.");
    expect(resumed).toContain("skills were invoked EARLIER in this session");
    expect(resumed).toContain("# Study plan");
    // The catalog is listed again too.
    expect(resumed).toContain("- todo:study-plan: Turn a learning goal");
  }, 180_000);

  it("refuses mixed skill batches, unlisted skills and loads over the limit", async () => {
    const load = { name: "Skill", arguments: { skill: "todo:study-plan" } };
    const { groq, config, open } = await startRuntime(
      (body) => {
        if (!body.tools?.length) {
          return { text: "Title" };
        }
        const answered = body.messages.findLastIndex(
          (message) => message.role === "assistant" && !message.tool_calls?.length,
        );
        const current = body.messages.slice(answered + 1);
        if (current.some((message) => message.role === "tool")) {
          return { text: "Done." };
        }
        const input = JSON.stringify(current);
        if (input.includes("MIXED")) {
          return { calls: [load, { name: "mcp__todo__list_todos", arguments: {} }] };
        }
        if (input.includes("BUNDLED")) {
          return { calls: [{ name: "Skill", arguments: { skill: "dataviz" } }] };
        }
        return { calls: [load, load] };
      },
      500,
      { servers: {} },
      loadSkills(SKILLS_DIR),
    );
    const conversation = newConversation("skill rules");
    const session = open(conversation);
    await session.runTurn("MIXED");
    const message = "Error: Call Skill alone in its batch. No tools in this batch were executed.";
    expect(
      groq.requests
        .at(-1)!
        .body.messages.filter((item) => item.role === "tool")
        .map((item) => item.content),
    ).toEqual([message, message]);
    expect(new ActiveSkills(activeSkillsDatabase(config), conversation.id).load()).toEqual([]);

    await session.runTurn("BUNDLED");
    expect(String(groq.requests.at(-1)!.body.messages.at(-1)!.content)).toContain(
      "Skill dataviz is not in this session's skills allowlist",
    );

    const limited = open(newConversation("limit"), undefined, { maxToolCalls: 1 });
    expect(await limited.runTurn("TWO")).toBe(
      "This batch exceeds the remaining tool-call budget (0/1 used; 2 requested). No tools in this batch were executed. Earlier completed work was kept. Send a new message to continue.",
    );
  }, 180_000);
});

/** Claude Code's compaction request ends with its "create a detailed summary" prompt. */
function isSummaryRequest(body: ChatCompletionRequest): boolean {
  return JSON.stringify(body.messages.at(-1)).includes("create a detailed summary");
}

/** Write a recognizable summary when asked; otherwise number the chat answers. */
function summaryOrAnswer(): (body: ChatCompletionRequest) => Reply {
  let answers = 0;
  return (body) => {
    if (isSummaryRequest(body)) {
      return {
        text: "<analysis>draft</analysis>\n<summary>SUMMARY: learn decorators, short evening sessions, light travel week.</summary>",
      };
    }
    // Claude Code's side requests carry no tools; only chat turns are counted.
    if ((body.tools ?? []).length > 0) {
      answers += 1;
    }
    return { text: `Answer ${answers}.` };
  };
}

type Call = Extract<Reply, { call: unknown }>["call"];

const SAVE_PYTHON: Call = {
  name: "mcp__todo__save_todo",
  arguments: { project: "Python", minutes: 60, date: "2026-10-29" },
};
const LOOKUP: Call = { name: "mcp__todo__get_tool_history", arguments: {} };
const DRAFT_REQUEST: Call = {
  name: "mcp__todo__generate_todo_draft",
  arguments: { projects: ["Python", "English"], date: "2026-11-09", max_minutes: 90 },
};

/** The separate draft query: Claude Code offers only its StructuredOutput tool. */
function isDraftQuery(body: ChatCompletionRequest): boolean {
  return body.tools?.some((item) => item.function.name === "StructuredOutput") ?? false;
}

/**
 * For each input containing a key, make its tool calls one per step, then
 * answer. The current input is everything after the last plain answer, so tool
 * requests and results of this input are counted, not those of earlier ones.
 */
function plannedCalls(plan: Record<string, Call[]>): (body: ChatCompletionRequest) => Reply {
  return (body) => {
    if (isSummaryRequest(body)) {
      return { text: "<analysis>draft</analysis>\n<summary>SUMMARY: a todo was saved.</summary>" };
    }
    const answered = body.messages.findLastIndex(
      (message) => message.role === "assistant" && !message.tool_calls?.length,
    );
    const current = body.messages.slice(answered + 1);
    const key = Object.keys(plan).find((item) => JSON.stringify(current).includes(item));
    const calls = key ? plan[key]! : [];
    const done = current.filter((message) => message.role === "tool").length;
    return done < calls.length ? { call: calls[done]! } : { text: "Done." };
  };
}

/** The records in the get_tool_history result that this request sends back. */
function lookupResult(body: ChatCompletionRequest): { tool_name: string; result: string }[] {
  const last = body.messages.at(-1)!;
  expect(last.role).toBe("tool");
  return JSON.parse(String(last.content)) as { tool_name: string; result: string }[];
}
