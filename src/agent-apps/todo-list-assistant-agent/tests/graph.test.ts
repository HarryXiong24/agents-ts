/** Run the real graph with a fake model: tools, history, limits, drafts and summaries. */

import { AIMessage, ToolMessage, type BaseMessage } from "@langchain/core/messages";
import { describe, expect, it, vi } from "vitest";

import { buildGraph } from "../agent/graph.js";
import { olderMessagesToSummarize, SummaryError } from "../agent/nodes/summarize.js";
import { AGENT_CONFIG } from "../config/index.js";
import { CONFIG, TODO, ask, makeModel, systemText, tempSaver, tempStore } from "./helpers.js";

vi.spyOn(console, "log").mockImplementation(() => {});

const toolResults = (messages: BaseMessage[]) =>
  messages.filter((message) => ToolMessage.isInstance(message)).map((message) => message.text);

describe("ReAct loop", () => {
  it("saves a todo, reloads it into the next system prompt, and records history", async () => {
    const store = tempStore();
    const model = makeModel(
      [{ name: "save_todo", args: TODO }],
      "Saved.",
      [{ name: "get_tool_history", id: "history" }],
      "Here is the history.",
    );
    const graph = buildGraph(model, { store, checkpointer: tempSaver() });

    const first = await graph.invoke(ask("Save Python"), CONFIG);
    expect(first.messages.at(-1)!.text).toBe("Saved.");
    expect(store.loadTodos()).toEqual([TODO]);
    // The second model call sees the saved row loaded from SQLite.
    expect(systemText(model, 1)).toContain('"project": "Python"');
    expect(first.tool_history.map((record) => record.tool_name)).toEqual(["save_todo"]);
    expect(first.model_calls_this_turn).toBe(2);
    expect(first.tool_calls_this_turn).toBe(1);

    const second = await graph.invoke(ask("Which tools ran?"), CONFIG);
    const history = JSON.parse(toolResults(second.messages).at(-1)!) as { tool_name: string }[];
    expect(history.map((record) => record.tool_name)).toEqual(["save_todo"]);
    // The history lookup never records itself.
    expect(second.tool_history).toHaveLength(1);
  });

  it("formats known input errors and lets storage failures propagate", async () => {
    const store = tempStore();
    const model = makeModel(
      [{ name: "calculate", args: { a: 1, b: 0, operation: "divide" } }],
      [{ name: "save_todo", args: { project: "A", minutes: "30", date: "2026-11-04" }, id: "bad" }],
      "Explained.",
    );
    const graph = buildGraph(model, { store });
    const result = await graph.invoke(ask());
    const [divide, invalid] = toolResults(result.messages);
    expect(divide).toContain("Tool input is invalid.");
    expect(divide).toContain("The divisor must not be zero.");
    expect(invalid).toContain("expected number, received string");

    const broken = buildGraph(makeModel([{ name: "list_todos" }]), { store });
    vi.spyOn(store, "loadTodos").mockImplementationOnce(() => {
      throw new Error("disk failure");
    });
    await expect(broken.invoke(ask())).rejects.toThrow("disk failure");
  });

  it("stops at the model-call limit without another model request", async () => {
    const calls = Array.from({ length: AGENT_CONFIG.maxModelCallsPerTurn }, (_, index) => [
      { name: "get_current_time", id: `t${index}` },
    ]);
    const model = makeModel(...calls, "never used");
    const result = await buildGraph(model, { store: tempStore() }).invoke(ask());
    expect(result.messages.at(-1)!.text).toContain("model-call limit");
    expect(model.callCount).toBe(AGENT_CONFIG.maxModelCallsPerTurn);
  });

  it("rejects a batch over the tool budget before any effects", async () => {
    const store = tempStore();
    const batch = Array.from({ length: AGENT_CONFIG.maxToolCallsPerTurn + 1 }, (_, index) => ({
      name: "save_todo",
      args: { ...TODO, project: `Task ${index}` },
      id: `s${index}`,
    }));
    const model = makeModel(batch);
    const result = await buildGraph(model, { store }).invoke(ask());
    expect(store.loadTodos()).toEqual([]);
    expect(toolResults(result.messages).every((text) => text.startsWith("Not executed"))).toBe(
      true,
    );
    expect(result.messages.at(-1)!.text).toContain("remaining tool-call budget");
    expect(result.tool_calls_this_turn).toBe(0);
    expect(model.callCount).toBe(1);
  });

  it("requires generate_todo_draft and load_skill to run alone", async () => {
    const store = tempStore();
    const draftArgs = { projects: ["A"], date: "2026-11-04", max_minutes: 30 };
    const model = makeModel(
      [
        { name: "generate_todo_draft", args: draftArgs, id: "d" },
        { name: "save_todo", args: TODO, id: "s" },
      ],
      "Understood.",
    );
    const result = await buildGraph(model, { store }).invoke(ask());
    expect(toolResults(result.messages)).toEqual([
      "Call generate_todo_draft alone in its batch. No tools in this batch were executed.",
      "Call generate_todo_draft alone in its batch. No tools in this batch were executed.",
    ]);
    expect(store.loadTodos()).toEqual([]);
    expect(result.todo_draft).toBeNull();
  });
});

describe("draft branch", () => {
  const request = { projects: ["Read", "Write"], date: "2026-11-04", max_minutes: 60 };

  it("generates, validates and presents one unsaved draft", async () => {
    const store = tempStore();
    const draft = {
      todos: [
        { project: "Read", minutes: 25, date: "2026-11-04" },
        { project: "Write", minutes: 30, date: "2026-11-04" },
      ],
    };
    const model = makeModel(
      [{ name: "generate_todo_draft", args: request }],
      JSON.stringify(draft),
    );
    const result = await buildGraph(model, { store }).invoke(ask());
    expect(result.todo_draft).toEqual(draft);
    expect(result.messages.at(-1)!.text).toBe(
      "Todo draft for 2026-11-04:\n- Read: 25 minutes\n- Write: 30 minutes\n" +
        "Total: 55 / 60 minutes.\nNot saved. Ask to save this draft if you want to keep it.",
    );
    expect(store.loadTodos()).toEqual([]);
    // The draft call asked for JSON mode; ordinary chat calls did not.
    expect(model.calls[1]!.options).toMatchObject({ response_format: { type: "json_object" } });
  });

  it("reports an over-budget or malformed candidate without saving it", async () => {
    const over = {
      todos: [
        { project: "Read", minutes: 40, date: "2026-11-04" },
        { project: "Write", minutes: 40, date: "2026-11-04" },
      ],
    };
    for (const [reply, detail] of [
      [JSON.stringify(over), "exceeding the 60-minute budget"],
      ["not json", "did not match the TodoDraft schema"],
    ] as const) {
      const model = makeModel([{ name: "generate_todo_draft", args: request }], reply);
      const result = await buildGraph(model, { store: tempStore() }).invoke(ask());
      expect(result.todo_draft).toBeNull();
      expect(result.messages.at(-1)!.text).toContain("Could not create a valid draft.");
      expect(result.messages.at(-1)!.text).toContain(detail);
    }
  });
});

describe("rolling summary", () => {
  it("summarizes complete older turns and keeps recent ones", async () => {
    const long = "x".repeat(AGENT_CONFIG.summaryTriggerTokens * 4);
    const replies = Array.from({ length: 3 }, (_, index) => `Answer ${index} ${long}`);
    const model = makeModel(...replies, "Summary of turn zero.", "Fresh answer.");
    const graph = buildGraph(model, { store: tempStore(), checkpointer: tempSaver() });
    // Three turns: the current turn plus two kept turns leave nothing older yet.
    for (let turn = 0; turn < 3; turn += 1) {
      await graph.invoke(ask(`Question ${turn}`), CONFIG);
    }
    // The fourth turn summarizes turn zero before the model answers.
    const result = await graph.invoke(ask("Question 3"), CONFIG);
    expect(result.summary).toBe("Summary of turn zero.");
    expect(result.messages[0]!.text).toBe("Question 1");
    expect(result.messages.at(-1)!.text).toBe("Fresh answer.");
    expect(systemText(model)).toContain("Summary of turn zero.");
  });

  it("never splits a tool request from its result", () => {
    const messages = [
      ...ask("one").messages,
      new AIMessage({ content: "", tool_calls: [{ name: "x", args: {}, id: "1" }] }),
      new AIMessage("orphan reply"),
      ...ask("two").messages,
      new AIMessage("ok"),
      ...ask("three").messages,
      new AIMessage("ok"),
      ...ask("four").messages,
    ];
    expect(olderMessagesToSummarize(messages, 2)).toEqual([]);
  });

  it("keeps the original messages when the summary is empty", async () => {
    const long = "x".repeat(AGENT_CONFIG.summaryTriggerTokens * 4);
    const model = makeModel(`A ${long}`, `B ${long}`, `C ${long}`, "  ");
    const graph = buildGraph(model, { store: tempStore(), checkpointer: tempSaver() });
    for (const text of ["1", "2", "3"]) {
      await graph.invoke(ask(text), CONFIG);
    }
    await expect(graph.invoke(ask("4"), CONFIG)).rejects.toThrow(SummaryError);
    const state = await graph.getState(CONFIG);
    expect((state.values as { messages: BaseMessage[] }).messages[0]!.text).toBe("1");
  });
});
