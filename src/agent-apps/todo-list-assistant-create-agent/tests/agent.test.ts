/** Run the createAgent loop with a fake model: middleware order, limits, HITL and drafts. */

import { ToolMessage, type BaseMessage } from "@langchain/core/messages";
import { Command } from "@langchain/langgraph";
import { describe, expect, it, vi } from "vitest";

import { buildAgent } from "../agent/agent.js";
import { listThreads } from "../agent/checkpoints.js";
import { McpConnections } from "../agent/mcp.js";
import { loadSkills } from "../agent/skills.js";
import { AGENT_CONFIG, APP_DIR, SKILLS_DIR, type McpConfig } from "../config/index.js";
import { chat, reviewApprovals, selectThread } from "../console.js";
import {
  CONFIG,
  ScriptedTerminal,
  TODO,
  ask,
  firstInterruptId,
  interruptsOf,
  makeModel,
  systemText,
  tempSaver,
  tempStore,
} from "./helpers.js";

const log = vi.spyOn(console, "log").mockImplementation(() => {});
const printed = () => log.mock.calls.map((args) => args.join(" ")).join("\n");
const toolTexts = (messages: BaseMessage[]) =>
  messages.filter((message) => ToolMessage.isInstance(message)).map((message) => message.text);

const deletion = {
  name: "delete_todo",
  args: { project: "Clean room", date: "2026-11-06" },
  id: "del",
};
const reject = { type: "reject", message: "The user rejected this operation." } as const;

describe("standard loop with application middleware", () => {
  it("refreshes saved todos for each model call and records history once", async () => {
    const store = tempStore();
    const model = makeModel(
      [{ name: "save_todo", args: TODO, id: "save" }],
      "Saved.",
      [{ name: "get_tool_history", id: "history" }],
      "History shown.",
    );
    const agent = buildAgent(model, { store, checkpointer: tempSaver() });
    const first = await agent.invoke(ask("Save Python"), CONFIG);
    expect(first.messages.at(-1)!.text).toBe("Saved.");
    expect(systemText(model, 1)).toContain('"project": "Python"');
    expect(first.tool_history.map((record) => record.tool_name)).toEqual(["save_todo"]);
    expect(first.model_calls_this_turn).toBe(2);
    expect(first.tool_calls_this_turn).toBe(1);

    const second = await agent.invoke(
      { ...ask("Which tools ran?"), recorded_tool_call_ids: [], draft_reply: null },
      CONFIG,
    );
    expect(JSON.parse(toolTexts(second.messages).at(-1)!)).toHaveLength(1);
    expect(second.tool_history).toHaveLength(1);
  });

  it("stops at the model-call limit without another provider request", async () => {
    const calls = Array.from({ length: AGENT_CONFIG.maxModelCallsPerTurn }, (_, index) => [
      { name: "get_current_time", id: `t${index}` },
    ]);
    const model = makeModel(...calls, "never used");
    const result = await buildAgent(model, { store: tempStore() }).invoke(ask());
    expect(model.callCount).toBe(AGENT_CONFIG.maxModelCallsPerTurn);
    expect(result.messages.at(-1)!.text).toContain("model-call limit");
    expect(result.model_calls_this_turn).toBe(AGENT_CONFIG.maxModelCallsPerTurn);
  });

  it("declines a multi-call batch and applies the limit after jumping back", async () => {
    const store = tempStore();
    const batch = [
      { name: "save_todo", args: TODO, id: "a" },
      { name: "list_todos", id: "b" },
    ];
    // The decline jumps straight back to the model, skipping beforeModel hooks in
    // LangChain JS; wrapModelCall still sees the limit.
    const model = makeModel(batch, "never used");
    const result = await buildAgent(model, { store }).invoke({
      ...ask(),
      model_calls_this_turn: AGENT_CONFIG.maxModelCallsPerTurn - 1,
    });
    expect(store.loadTodos()).toEqual([]);
    expect(toolTexts(result.messages)[0]).toBe(
      "Call exactly one tool per model step; this entire batch was declined. No tools in this batch were executed.",
    );
    expect(model.callCount).toBe(1);
    expect(result.messages.at(-1)!.text).toContain("model-call limit");
    expect(result.tool_calls_this_turn).toBe(2);
  });

  it("ends the turn when a batch exceeds the tool budget", async () => {
    const calls = Array.from({ length: AGENT_CONFIG.maxToolCallsPerTurn + 1 }, (_, index) => ({
      name: "get_current_time",
      id: `t${index}`,
    }));
    const model = makeModel(calls);
    const result = await buildAgent(model, { store: tempStore() }).invoke(ask());
    expect(result.messages.at(-1)!.text).toContain("remaining tool-call budget");
    expect(model.callCount).toBe(1);
  });

  it("formats known input errors as tool results", async () => {
    const model = makeModel(
      [{ name: "save_todo", args: { project: "A", minutes: "30", date: "2026-11-04" } }],
      [{ name: "calculate", args: { a: 1, b: 0, operation: "divide" }, id: "div" }],
      "Explained.",
    );
    const result = await buildAgent(model, { store: tempStore() }).invoke(ask());
    const [invalid, divide] = toolTexts(result.messages);
    expect(invalid).toContain("Tool input is invalid.");
    expect(divide).toContain("The divisor must not be zero.");
  });
});

describe("built-in human approval", () => {
  it.each([true, false])("reserves budget before approval (approved=%s)", async (approved) => {
    const store = tempStore();
    store.saveTodo("Clean room", 30, "2026-11-06");
    const deleteSpy = vi.spyOn(store, "deleteTodo");
    const agent = buildAgent(makeModel([deletion], "Done."), { store, checkpointer: tempSaver() });
    const paused = await agent.invoke(ask("Delete it"), CONFIG);
    expect(interruptsOf(paused)[0]!.value).toMatchObject({
      actionRequests: [{ name: "delete_todo", args: deletion.args }],
    });
    expect(deleteSpy).not.toHaveBeenCalled();
    const decisions = approved ? [{ type: "approve" as const }] : [reject];
    const result = await agent.invoke(
      new Command({ resume: { [firstInterruptId(paused)]: { decisions } } }),
      CONFIG,
    );
    expect(deleteSpy).toHaveBeenCalledTimes(approved ? 1 : 0);
    expect(store.loadTodos()).toHaveLength(approved ? 0 : 1);
    expect(result.tool_calls_this_turn).toBe(1);
    expect(result.tool_history[0]!.result).toContain(approved ? "Deleted todo" : "rejected");
  });

  it("keeps a pending approval across console sessions", async () => {
    const store = tempStore();
    store.saveTodo("Clean room", 30, "2026-11-06");
    const saver = tempSaver();
    const agent = buildAgent(makeModel([deletion], "Deleted as approved."), {
      store,
      checkpointer: saver,
    });
    await chat(agent, new ScriptedTerminal(["Delete it", "exit"]), "offline");
    expect(printed()).toContain("Approval is still pending.");
    expect(listThreads(saver)).toEqual(["offline"]);
    log.mockClear();
    await chat(agent, new ScriptedTerminal(["y", "exit"]), "offline");
    expect(printed()).toContain("Assistant: Deleted as approved.");
    expect(store.loadTodos()).toEqual([]);
    expect(await selectThread(listThreads(saver), new ScriptedTerminal(["1"]))).toBe("offline");
  });

  it("translates console answers into HITL decisions", async () => {
    const pending = [
      { id: "i", value: { actionRequests: [{ name: "x", args: {} }], reviewConfigs: [] } },
    ];
    expect(await reviewApprovals(pending, new ScriptedTerminal(["n"]))).toEqual({
      i: {
        decisions: [
          {
            type: "reject",
            message:
              "The user rejected this operation. Do not retry it without a new user request.",
          },
        ],
      },
    });
    expect(await reviewApprovals(pending, new ScriptedTerminal(["exit"]))).toBeNull();
  });
});

describe("return-direct draft tool", () => {
  const request = { projects: ["Read", "Write"], date: "2026-11-04", max_minutes: 60 };

  it("presents one unsaved draft without a second model reply", async () => {
    const draft = {
      todos: [
        { project: "Read", minutes: 30, date: "2026-11-04" },
        { project: "Write", minutes: 30, date: "2026-11-04" },
      ],
    };
    const store = tempStore();
    const model = makeModel(
      [{ name: "generate_todo_draft", args: request }],
      JSON.stringify(draft),
    );
    const result = await buildAgent(model, { store }).invoke(ask());
    expect(result.todo_draft).toEqual(draft);
    expect(result.draft_reply).toBeNull();
    expect(result.messages.at(-1)!.text).toContain("Total: 60 / 60 minutes.");
    expect(model.callCount).toBe(2);
    expect(store.loadTodos()).toEqual([]);
    expect(result.tool_history.map((record) => record.tool_name)).toEqual(["generate_todo_draft"]);
  });

  it("reports an invalid candidate and clears the previous draft", async () => {
    const model = makeModel([{ name: "generate_todo_draft", args: request }], '{"todos": []}');
    const result = await buildAgent(model, { store: tempStore() }).invoke({
      ...ask(),
      todo_draft: { todos: [{ project: "Old", minutes: 5, date: "2026-11-01" }] },
    });
    expect(result.todo_draft).toBeNull();
    expect(result.messages.at(-1)!.text).toContain("Could not create a valid draft.");
  });
});

describe("skills, summaries and MCP", () => {
  it("loads a skill through a Command update", async () => {
    const skills = loadSkills(SKILLS_DIR);
    const model = makeModel(
      [{ name: "load_skill", args: { name: "todo-cleanup" }, id: "load" }],
      "Ready.",
    );
    const result = await buildAgent(model, { store: tempStore(), skills }).invoke(ask());
    expect(result.active_skills).toEqual(["todo-cleanup"]);
    expect(systemText(model, 0)).not.toContain("## Skill: todo-cleanup");
    expect(systemText(model, 1)).toContain("## Skill: todo-cleanup");
  });

  it("summarizes older messages with the built-in middleware", async () => {
    const long = "x".repeat(AGENT_CONFIG.summaryTriggerTokens * 4);
    const model = makeModel(`A ${long}`, `B ${long}`, `C ${long}`, "Summary text.", "Fresh.");
    const saver = tempSaver();
    const agent = buildAgent(model, { store: tempStore(), checkpointer: saver });
    await chat(agent, new ScriptedTerminal(["one", "two", "three", "four", "exit"]), "offline");
    expect(printed()).toContain("Context: Earlier conversation summarized; recent turns kept.");
    expect(printed()).toContain("Assistant: Fresh.");
  });

  it("pauses MCP tools for approval unless their server opts out", async () => {
    const config: McpConfig = {
      servers: {
        pomodoro: {
          transport: "stdio",
          command: "node",
          args: ["--import", "tsx", "mcp-servers/pomodoro.ts"],
          cwd: APP_DIR,
          require_approval: true,
          timeout: 30,
        },
      },
    };
    const { connections, tools } = await McpConnections.open(config);
    try {
      const agent = buildAgent(
        makeModel([{ name: "pomodoro_plan_pomodoros", args: { minutes: 60 } }], "Ok."),
        {
          store: tempStore(),
          mcpTools: tools,
          checkpointer: tempSaver(),
        },
      );
      const paused = await agent.invoke(ask(), CONFIG);
      const result = await agent.invoke(
        new Command({
          resume: { [firstInterruptId(paused)]: { decisions: [{ type: "approve" }] } },
        }),
        CONFIG,
      );
      expect(toolTexts(result.messages)[0]).toContain("3 focus blocks");
    } finally {
      await connections.close();
    }
  });
});
