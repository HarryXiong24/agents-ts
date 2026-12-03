/** Exercise human approval, checkpoint replay and durable console recovery offline. */

import { ToolMessage, type BaseMessage } from "@langchain/core/messages";
import { Command } from "@langchain/langgraph";
import { describe, expect, it, vi } from "vitest";

import { listThreads } from "../agent/checkpoints.js";
import { buildGraph } from "../agent/graph.js";
import { chat, reviewApprovals, selectThread } from "../console.js";
import {
  CONFIG,
  ask,
  makeModel,
  ScriptedTerminal,
  tempSaver,
  tempStore,
  firstInterruptId,
  interruptsOf,
} from "./helpers.js";

const log = vi.spyOn(console, "log").mockImplementation(() => {});
const printed = () => log.mock.calls.map((args) => args.join(" ")).join("\n");

const deletion = {
  name: "delete_todo",
  args: { project: "Clean room", date: "2026-11-06" },
  id: "del",
};

describe("approval interrupts", () => {
  it.each([true, false])("pauses before deleting, then applies approved=%s", async (approved) => {
    const store = tempStore();
    store.saveTodo("Clean room", 30, "2026-11-06");
    const deleteSpy = vi.spyOn(store, "deleteTodo");
    const model = makeModel([deletion], "Done.");
    const graph = buildGraph(model, { store, checkpointer: tempSaver() });

    const paused = await graph.invoke(ask("Delete it"), CONFIG);
    const interrupt = interruptsOf(paused)[0]!;
    expect(interrupt.value).toEqual({
      kind: "tool_approval",
      tool_name: "delete_todo",
      tool_call_id: "del",
      args: deletion.args,
    });
    expect(deleteSpy).not.toHaveBeenCalled();
    expect((await graph.getState(CONFIG)).next).toEqual(["tools"]);

    const result = await graph.invoke(
      new Command({ resume: { [interrupt.id!]: { approved } } }),
      CONFIG,
    );
    expect(deleteSpy).toHaveBeenCalledTimes(approved ? 1 : 0);
    expect(store.loadTodos()).toHaveLength(approved ? 0 : 1);
    const toolMessage = result.messages.find((message: BaseMessage) =>
      ToolMessage.isInstance(message),
    );
    expect(toolMessage?.text).toContain(
      approved ? "Deleted todo" : "The user rejected this tool call",
    );
    expect(result.tool_history.map((record) => record.result)).toEqual([toolMessage?.text]);
    expect(result.tool_calls_this_turn).toBe(1);
  });

  it("reuses checkpointed results of earlier calls in the batch after resume", async () => {
    const store = tempStore();
    store.saveTodo("Clean room", 30, "2026-11-06");
    const model = makeModel(
      [
        {
          name: "save_todo",
          args: { project: "Read", minutes: 20, date: "2026-11-06" },
          id: "save",
        },
        deletion,
      ],
      "Both handled.",
    );
    const graph = buildGraph(model, { store, checkpointer: tempSaver() });
    const saveSpy = vi.spyOn(store, "saveTodo");

    const paused = await graph.invoke(ask(), CONFIG);
    expect(saveSpy).toHaveBeenCalledTimes(1);
    await graph.invoke(
      new Command({ resume: { [firstInterruptId(paused)]: { approved: true } } }),
      CONFIG,
    );
    // The save task finished before the pause; its cached result is replayed.
    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(store.loadTodos().map((todo) => todo.project)).toEqual(["Read"]);
  });

  it("rejects a resume value without an explicit boolean", async () => {
    const store = tempStore();
    const graph = buildGraph(makeModel([deletion]), { store, checkpointer: tempSaver() });
    const paused = await graph.invoke(ask(), CONFIG);
    await expect(
      graph.invoke(
        new Command({ resume: { [firstInterruptId(paused)]: { approved: "yes" } } }),
        CONFIG,
      ),
    ).rejects.toThrow("explicit boolean");
  });
});

describe("console", () => {
  it("lists saved threads, refuses duplicates and names a new one", async () => {
    const saver = tempSaver();
    expect(listThreads(saver)).toEqual([]);
    await buildGraph(makeModel("Hi."), { store: tempStore(), checkpointer: saver }).invoke(ask(), {
      configurable: { thread_id: "work" },
    });
    const threads = listThreads(saver);
    expect(threads).toEqual(["work"]);
    expect(await selectThread(threads, new ScriptedTerminal(["1"]))).toBe("work");
    const terminal = new ScriptedTerminal(["9", "0", "work", "0", "home"]);
    expect(await selectThread(threads, terminal)).toBe("home");
    expect(printed()).toContain("That conversation already exists.");
    expect(await selectThread(threads, new ScriptedTerminal(["exit"]))).toBeNull();
  });

  it("asks until it gets y, n or exit", async () => {
    const pending = [
      {
        id: "i1",
        value: { kind: "tool_approval", tool_name: "delete_todo", tool_call_id: "c", args: {} },
      },
    ];
    expect(await reviewApprovals(pending, new ScriptedTerminal(["maybe", "y"]))).toEqual({
      i1: { approved: true },
    });
    expect(await reviewApprovals(pending, new ScriptedTerminal(["exit"]))).toBeNull();
    await expect(
      reviewApprovals([{ id: "x", value: {} }], new ScriptedTerminal([])),
    ).rejects.toThrow("Unsupported pending approval");
  });

  it("keeps a pending approval across restarts and finishes it later", async () => {
    const store = tempStore();
    store.saveTodo("Clean room", 30, "2026-11-06");
    const saver = tempSaver();
    const model = makeModel([deletion], "Deleted as approved.");
    const graph = buildGraph(model, { store, checkpointer: saver });

    // First session: the user leaves the approval pending.
    await chat(graph, new ScriptedTerminal(["Delete it", "exit"]), "offline");
    expect(printed()).toContain("Approval is still pending.");
    expect(store.loadTodos()).toHaveLength(1);

    // Second session on the same checkpoint file reviews it before new input.
    log.mockClear();
    const terminal = new ScriptedTerminal(["y", "exit"]);
    await chat(graph, terminal, "offline");
    expect(terminal.prompts[0]).toBe("Approve this call? [y/n/exit]: ");
    expect(printed()).toContain("Assistant: Deleted as approved.");
    expect(store.loadTodos()).toEqual([]);
  });

  it("reports a provider failure, then resumes the unfinished turn", async () => {
    const store = tempStore();
    const saver = tempSaver();
    const failing = makeModel(new Error("boom"));
    const graph = buildGraph(failing, { store, checkpointer: saver });
    // Generic errors are not user-correctable and propagate with their stack.
    await expect(chat(graph, new ScriptedTerminal(["Hello"]), "offline")).rejects.toThrow("boom");

    log.mockClear();
    const recovered = buildGraph(makeModel("Recovered."), { store, checkpointer: saver });
    await chat(recovered, new ScriptedTerminal(["exit"]), "offline");
    expect(printed()).toContain("Resuming the unfinished turn.");
    expect(printed()).toContain("Assistant: Recovered.");
    const state = await recovered.getState(CONFIG);
    expect(state.next).toEqual([]);
  });
});
