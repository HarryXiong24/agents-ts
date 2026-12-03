/** Console menus, conversation input/output, and expected error messages. */

import { HumanMessage, type BaseMessage } from "@langchain/core/messages";
import type { RunnableConfig } from "@langchain/core/runnables";
import { Command, GraphRecursionError, type Interrupt } from "@langchain/langgraph";
import { SqliteError } from "better-sqlite3";
import {
  APIConnectionError,
  APIConnectionTimeoutError,
  APIError,
  AuthenticationError,
  BadRequestError,
  NotFoundError,
  PermissionDeniedError,
  RateLimitError,
  UnprocessableEntityError,
} from "groq-sdk";

import { InputTypeError, InputValueError } from "./agent/errors.js";
import type { TodoGraph } from "./agent/graph.js";
import { McpServerError } from "./agent/mcp.js";
import type { ToolApprovalDecision, ToolApprovalRequest } from "./agent/middleware/index.js";
import { SummaryError } from "./agent/nodes/summarize.js";
import { InputClosedError, type Terminal } from "./terminal.js";

/** Explain the final SDK failure without starting another retry layer. */
export function describeApiError(error: Error): string {
  if (error instanceof AuthenticationError) {
    return "Authentication failed. Check GROQ_API_KEY in the agent-local .env.";
  }
  if (error instanceof PermissionDeniedError) {
    return "Permission denied. Check your API key's access to the selected model.";
  }
  if (error instanceof NotFoundError) {
    return "Model or endpoint not found. Check AGENT_MODEL and GROQ_BASE_URL.";
  }
  if (error instanceof BadRequestError || error instanceof UnprocessableEntityError) {
    return (
      "The provider rejected the request. Check the model's supported request " +
      "format, tool arguments, and structured-output settings."
    );
  }
  if (error instanceof RateLimitError) {
    return "The provider rate limit or quota was reached. Wait or check your quota before trying again.";
  }
  // APIConnectionTimeoutError is also an APIConnectionError; check it first.
  if (error instanceof APIConnectionTimeoutError) {
    return "The model request timed out. Check the connection and configured timeout.";
  }
  if (error instanceof APIConnectionError) {
    return "Could not connect to the model provider. Check your network and GROQ_BASE_URL.";
  }
  if (error instanceof APIError && typeof error.status === "number") {
    if (error.status >= 500) {
      return "The model provider reported a server error. Try again later.";
    }
    return `The provider request failed with HTTP ${error.status}. Check its error details.`;
  }
  return "The model API request failed. Check the provider's error details.";
}

const EXIT_WORDS = new Set(["exit", "quit"]);
const isExit = (text: string) => EXIT_WORDS.has(text.trim().toLowerCase());

/** Choose a saved conversation or name a new one; return null to exit. */
export async function selectThread(threads: string[], terminal: Terminal): Promise<string | null> {
  const choices = new Map(threads.map((thread, index) => [String(index + 1), thread]));
  console.log("------");
  console.log("Conversations");
  if (threads.length === 0) {
    console.log("No saved conversations yet.");
  }
  for (const [number, thread] of choices) {
    console.log(`${number}. ${thread}`);
  }
  console.log("0. New conversation");
  console.log("\nType 'exit' to quit.");
  console.log("------");

  for (;;) {
    const choice = (await terminal.ask("Choose a conversation: ")).trim();
    if (isExit(choice)) {
      return null;
    }
    const chosen = choices.get(choice);
    if (chosen !== undefined) {
      return chosen;
    }
    if (choice === "0") {
      const name = (await terminal.ask("New conversation name (or 'exit' to quit): ")).trim();
      if (isExit(name)) {
        return null;
      }
      if (!name) {
        console.log("Conversation name must not be empty.");
      } else if (threads.includes(name)) {
        console.log("That conversation already exists. Choose its number to continue.");
      } else {
        // The first graph invocation creates its checkpoints automatically.
        return name;
      }
    } else {
      console.log("Enter a listed number, 0 to create a conversation, or 'exit'.");
    }
  }
}

/** Collect explicit decisions by interrupt ID; null leaves approvals pending. */
export async function reviewApprovals(
  pending: readonly Interrupt[],
  terminal: Terminal,
): Promise<Record<string, ToolApprovalDecision> | null> {
  const decisions: Record<string, ToolApprovalDecision> = {};
  for (const item of pending) {
    const payload = item.value as Partial<ToolApprovalRequest> | undefined;
    if (payload?.kind !== "tool_approval" || item.id === undefined) {
      throw new TypeError("Unsupported pending approval request.");
    }
    console.log("------");
    console.log("Human approval required");
    console.log(`Tool: ${payload.tool_name}`);
    console.log(`Call ID: ${payload.tool_call_id}`);
    console.log("Arguments:");
    console.log(JSON.stringify(payload.args, null, 2));
    for (;;) {
      const choice = (await terminal.ask("Approve this call? [y/n/exit]: ")).trim().toLowerCase();
      if (isExit(choice)) {
        return null;
      }
      if (["y", "yes", "n", "no"].includes(choice)) {
        decisions[item.id] = { approved: choice === "y" || choice === "yes" };
        break;
      }
      console.log("Enter y to approve, n to reject, or exit to leave it pending.");
    }
    console.log("------");
  }
  return decisions;
}

/** The final graph values after one invocation. */
interface TurnResult {
  messages: BaseMessage[];
  summary?: string;
  __interrupt__?: Interrupt[];
}

/** Explain an expected failure; return false for errors that should propagate. */
function reportFailure(error: unknown): boolean {
  if (error instanceof GraphRecursionError) {
    console.log(
      "Assistant: Too many tool steps this turn. Create a new conversation for a smaller request.\n",
    );
  } else if (error instanceof APIError) {
    console.log(
      `Assistant: This turn failed. ${describeApiError(error)} Details: ${error.message}\n`,
    );
  } else if (error instanceof McpServerError) {
    console.log(
      `Assistant: An MCP server request failed. Check mcp.json and the server. Details: ${error.message}\n`,
    );
  } else if (error instanceof SqliteError) {
    console.log(
      `Assistant: Database operation failed. Check the SQLite file or try again later. Details: ${error.message}\n`,
    );
  } else if (error instanceof SummaryError) {
    console.log(
      `Assistant: Summary failed. Original messages were kept. Details: ${error.message}\n`,
    );
  } else if (error instanceof InputValueError || error instanceof InputTypeError) {
    console.log(`Assistant: Invalid input or stored todo data. Details: ${error.message}\n`);
  } else if ((error as NodeJS.ErrnoException)?.code !== undefined && error instanceof Error) {
    // Node file-system errors carry a code such as ENOENT or EACCES.
    console.log(
      `Assistant: Storage access failed. Check the data files and permissions. Details: ${error.message}\n`,
    );
  } else {
    // Generic TypeErrors and other unexpected exceptions propagate with their
    // stack trace; only explicit validation errors are user-correctable.
    return false;
  }
  return true;
}

/** Run new turns and resumes; fixed dependencies are already bound to the graph. */
export async function chat(
  graph: TodoGraph,
  terminal: Terminal,
  threadId = "default",
): Promise<void> {
  const config: RunnableConfig = { configurable: { thread_id: threadId } };
  console.log("------");
  console.log("Todo List Assistant Agent is ready.\nType 'exit' to quit. ");
  console.log(`Conversation: ${threadId}.`);

  // Ctrl+C while the graph runs aborts this invocation instead of killing the
  // process, so the loop can leave cleanly and keep saved checkpoints.
  let running: AbortController | null = null;
  const onSigint = () => running?.abort(new InputClosedError("Interrupted."));
  process.on("SIGINT", onSigint);

  try {
    for (;;) {
      try {
        // A failed or interrupted run may have a pending node. Finish it first,
        // without appending a new user message or repeating completed steps.
        const snapshot = await graph.getState(config);
        running = new AbortController();
        const runConfig = { ...config, signal: running.signal };
        let result: TurnResult;
        if (snapshot.next.length > 0) {
          const interrupts = snapshot.tasks.flatMap((item) => item.interrupts);
          if (interrupts.length > 0) {
            // Approval is external input, not a new HumanMessage. Use the
            // saved interrupt ID and the same conversation's thread_id.
            const decisions = await reviewApprovals(interrupts, terminal);
            if (decisions === null) {
              console.log("Approval is still pending. Reopen this conversation to review it.");
              break;
            }
            result = await graph.invoke(new Command({ resume: decisions }), runConfig);
          } else {
            // Ordinary failed work has no approval answer to supply.
            console.log("Assistant: Resuming the unfinished turn.\n");
            result = await graph.invoke(null, runConfig);
          }
        } else {
          console.log("------");
          const text = (await terminal.ask("You: ")).trim();
          if (isExit(text)) {
            break;
          }
          if (!text) {
            continue;
          }
          // A new user message starts a new allowance. Resumes above omit
          // counters, retaining the same turn's checkpointed usage.
          // The messages reducer merges this new message with restored history.
          result = await graph.invoke(
            {
              messages: [new HumanMessage(text)],
              model_calls_this_turn: 0,
              tool_calls_this_turn: 0,
            },
            runConfig,
          );
        }

        // Compare message IDs before and after this invocation. A new conversation
        // has no saved messages, so the snapshot lookup defaults to [].
        const before = snapshot.values as Partial<TurnResult>;
        const oldIds = new Set((before.messages ?? []).map((message) => message.id));
        const newIds = new Set(result.messages.map((message) => message.id));
        const removed = [...oldIds].some((id) => !newIds.has(id));
        // Report compaction only when a nonempty summary exists and either
        // the summary changed or some previously saved messages were removed.
        if (result.summary && (result.summary !== (before.summary ?? "") || removed)) {
          // Summarization already happened in the graph; only show a notice here.
          console.log("------");
          console.log("Context: Earlier conversation summarized; recent turns kept.");
          console.log("------");
        }
        if ((result.__interrupt__ ?? []).length > 0) {
          // Report any committed summary before moving to approval review.
          // A paused run has no final assistant answer to print yet.
          continue;
        }
        // Always print the final reply, whether or not compaction occurred.
        console.log(`Assistant: ${result.messages.at(-1)?.text ?? ""}\n`);
      } catch (error) {
        if (error instanceof InputClosedError || running?.signal.aborted) {
          // Ctrl+D ends input; Ctrl+C interrupts input or graph execution.
          console.log();
          break;
        }
        if (reportFailure(error)) {
          break;
        }
        throw error;
      } finally {
        running = null;
      }
    }
  } finally {
    process.off("SIGINT", onSigint);
  }
  console.log("Saved checkpoints are kept. Restart and select this conversation to continue.");
  console.log("Assistant: Goodbye!");
}
