/** Small fake-model helpers; tests execute real graph nodes, tools and checkpoints. */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { AIMessage, HumanMessage } from "@langchain/core/messages";
import { fakeModel } from "langchain";
import { SqliteSaver } from "@langchain/langgraph-checkpoint-sqlite";
import type { Interrupt } from "@langchain/langgraph";
import { afterEach } from "vitest";

import { TodoStore } from "../agent/memory.js";
import type { ChatModel } from "../agent/model.js";
import type { Terminal } from "../terminal.js";
import { InputClosedError } from "../terminal.js";

export const CONFIG = { configurable: { thread_id: "offline" } };
export const TODO = { project: "Python", minutes: 30, date: "2026-11-15" };

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    cleanup();
  }
});

/** A fresh temporary directory removed after the test. */
export function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "todo-agent-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A todo store backed by a temporary SQLite file. */
export function tempStore(): TodoStore {
  return new TodoStore(path.join(tempDir(), "todos.sqlite"));
}

/** A SQLite checkpointer in a temporary file, closed after the test. */
export function tempSaver(): SqliteSaver {
  const saver = SqliteSaver.fromConnString(path.join(tempDir(), "checkpoints.sqlite"));
  cleanups.push(() => saver.db.close());
  return saver;
}

/** A tool call the fake model returns. */
export interface FakeCall {
  name: string;
  args?: Record<string, unknown>;
  id?: string;
}

/**
 * Queue responses in order: a string is a plain reply, an array is one batch
 * of tool calls, and an AIMessage or Error is returned or thrown as given.
 */
export function makeModel(...responses: (string | FakeCall[] | AIMessage | Error)[]) {
  const model = fakeModel();
  for (const response of responses) {
    if (typeof response === "string") {
      model.respond(new AIMessage(response));
    } else if (Array.isArray(response)) {
      // respondWithTools() would echo the whole input as content; keep it empty
      // so long system prompts do not inflate the conversation history.
      model.respond(
        new AIMessage({
          content: "",
          tool_calls: response.map((call, index) => ({
            name: call.name,
            args: call.args ?? {},
            id: call.id ?? `call-${index}`,
            type: "tool_call" as const,
          })),
        }),
      );
    } else {
      model.respond(response);
    }
  }
  return model as typeof model & ChatModel;
}

/** A new user turn, with counters reset as the console does. */
export function ask(text = "Hello") {
  return { messages: [new HumanMessage(text)], model_calls_this_turn: 0, tool_calls_this_turn: 0 };
}

/** The text of the system message the model saw on a recorded call. */
export function systemText(model: ReturnType<typeof makeModel>, call = -1): string {
  const messages = model.calls.at(call)?.messages ?? [];
  return messages[0]?.text ?? "";
}

/** A terminal that answers prompts from a script and records what was asked. */
export class ScriptedTerminal implements Terminal {
  readonly prompts: string[] = [];

  constructor(private readonly answers: string[]) {}

  ask(prompt: string): Promise<string> {
    this.prompts.push(prompt);
    const answer = this.answers.shift();
    if (answer === undefined) {
      return Promise.reject(new InputClosedError("Script finished."));
    }
    return Promise.resolve(answer);
  }

  close(): void {}
}

/** Pending interrupts returned by an invocation that paused. */
export function interruptsOf(result: object): Interrupt[] {
  return (result as { __interrupt__?: Interrupt[] }).__interrupt__ ?? [];
}

/** The ID of the first pending interrupt. */
export function firstInterruptId(result: object): string {
  const id = interruptsOf(result)[0]?.id;
  if (id === undefined) {
    throw new Error("Expected a pending interrupt.");
  }
  return id;
}
