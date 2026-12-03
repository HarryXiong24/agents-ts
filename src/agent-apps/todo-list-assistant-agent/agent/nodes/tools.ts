/** Execute tool requests sequentially and produce bounded execution-history updates. */

import { AIMessage, ToolMessage, type ToolCall } from "@langchain/core/messages";
import type { RunnableConfig } from "@langchain/core/runnables";
import type { StructuredToolInterface } from "@langchain/core/tools";
import { END, getConfig, task } from "@langchain/langgraph";

import type { AgentConfig } from "../../config/index.js";
import { handleToolError, toolCallMiddleware, type ToolCallRequest } from "../middleware/index.js";
import type { AgentStateUpdate, AgentStateValue, ToolCallRecord } from "../state.js";

const HISTORY_TOOL = "get_tool_history";

/** The current local time as ISO 8601 with the UTC offset, e.g. 2026-11-04T09:30:00+08:00. */
export function localTimestamp(now: Date = new Date()): string {
  const pad = (value: number, width = 2) => String(Math.abs(value)).padStart(width, "0");
  const offset = -now.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  return (
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}` +
    `T${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}` +
    `.${pad(now.getMilliseconds(), 3)}${sign}${pad(Math.trunc(offset / 60))}:${pad(offset % 60)}`
  );
}

/**
 * Invoke one tool the way LangGraph's ToolNode does, but let errors propagate so
 * the caller decides which ones become tool results. The second invoke argument
 * becomes the tool's ToolRuntime; the model never supplies it.
 */
export async function runTool(request: ToolCallRequest): Promise<ToolMessage> {
  const { toolCall: call, tool, state, config } = request;
  if (tool === undefined) {
    return new ToolMessage({
      content: `Error: ${call.name} is not a valid tool.`,
      name: call.name,
      tool_call_id: call.id ?? "",
      status: "error",
    });
  }
  const runtime = {
    ...config,
    config,
    state,
    toolCallId: call.id ?? "",
    toolCall: call,
    context: (config as { context?: unknown }).context,
    store: (config as { store?: unknown }).store ?? null,
  };
  // Invoking with a ToolCall makes the tool return a ToolMessage for that call.
  const output: unknown = await tool.invoke({ ...call, type: "tool_call" }, runtime);
  if (ToolMessage.isInstance(output)) {
    return output;
  }
  return new ToolMessage({
    content: typeof output === "string" ? output : JSON.stringify(output),
    name: tool.name,
    tool_call_id: call.id ?? "",
    status: "success",
  });
}

/** Run the wrappers, then format only known input errors as error results. */
export async function executeToolCall(request: ToolCallRequest): Promise<ToolMessage> {
  try {
    return await toolCallMiddleware(request, runTool);
  } catch (error) {
    // handleToolError rethrows interrupts, storage failures and program errors.
    return new ToolMessage({
      content: handleToolError(error),
      name: request.toolCall.name,
      tool_call_id: request.toolCall.id ?? "",
      status: "error",
    });
  }
}

/** Every call in a rejected batch gets one error result, so messages stay paired. */
function decline(calls: ToolCall[], content: string): ToolMessage[] {
  return calls.map(
    (call) =>
      new ToolMessage({ content, tool_call_id: call.id ?? "", name: call.name, status: "error" }),
  );
}

/** Bind an executor while checkpoint tasks receive only State and call data. */
export class ToolsNode {
  private readonly executeTool: (state: AgentStateValue, call: ToolCall) => Promise<ToolMessage>;

  constructor(
    tools: readonly StructuredToolInterface[],
    private readonly agentConfig: AgentConfig,
  ) {
    const byName = new Map(tools.map((item) => [item.name, item]));
    // Checkpoint one call's result so replay can reuse completed executions.
    // The tool map is captured here, not passed as a task argument.
    // TaskFunc's output type is the function's return value, here a Promise; the
    // wrapper below awaits through both layers to the ToolMessage.
    const execute = task<[AgentStateValue, ToolCall], Promise<ToolMessage>>(
      "execute_tool",
      async (state, call) => {
        const request = state.messages.at(-1);
        if (request === undefined || !AIMessage.isInstance(request)) {
          throw new TypeError("The tool task requires an AIMessage.");
        }
        // Isolate one request while preserving the pre-batch State for runtime injection.
        const singleRequest = new AIMessage({
          content: request.content,
          id: request.id,
          tool_calls: [call],
          additional_kwargs: request.additional_kwargs,
          response_metadata: request.response_metadata,
        });
        const toolState: AgentStateValue = {
          ...state,
          messages: [...state.messages.slice(0, -1), singleRequest],
        };
        // getConfig() reads the task's graph config from async context; it is not a
        // task argument. Inputs and the returned ToolMessage are checkpoint data.
        const config: RunnableConfig = getConfig();
        return executeToolCall({
          toolCall: call,
          tool: byName.get(call.name),
          state: toolState,
          config,
        });
      },
    );
    this.executeTool = async (state, call) => execute(state, call);
  }

  /** Return completed tool messages alongside this batch's history records. */
  tools = async (state: AgentStateValue): Promise<AgentStateUpdate> => {
    const request = state.messages.at(-1);
    if (request === undefined || !AIMessage.isInstance(request)) {
      throw new TypeError("The tool node requires an AIMessage with tool calls.");
    }
    const calls = request.tool_calls ?? [];

    const draftCalls = calls.filter((call) => call.name === "generate_todo_draft");
    const skillLoads = calls.filter((call) => call.name === "load_skill");
    const used = state.tool_calls_this_turn ?? 0;
    const requested = calls.length;
    const overLimit = used + requested > this.agentConfig.maxToolCallsPerTurn;

    let toolMessages: ToolMessage[];
    if (overLimit) {
      // Reject the whole batch before any effects or approval prompts.
      // Complete every tool request so the next turn has valid message pairs.
      toolMessages = decline(
        calls,
        "Not executed: this batch exceeds the turn's tool-call limit. Continue only after a new user request.",
      );
    } else if (draftCalls.length > 0 && calls.length !== 1) {
      // Drafting ends the turn, so mixing it with writes or other calls
      // would skip follow-up work. Reject the whole batch before side effects.
      toolMessages = decline(
        calls,
        "Call generate_todo_draft alone in its batch. No tools in this batch were executed.",
      );
    } else if (skillLoads.length > 0 && calls.length !== 1) {
      // Other calls see pre-batch runtime State. Load a skill in its own
      // step so its instructions and reference access are active next.
      toolMessages = decline(
        calls,
        "Call load_skill alone in its batch. No tools in this batch were executed.",
      );
    } else {
      // Stable task order lets checkpoints match cached results after a restart.
      // Wait for each call before starting the next; approvals never race for input.
      toolMessages = [];
      for (const call of calls) {
        toolMessages.push(await this.executeTool(state, call));
      }
    }

    const callsById = new Map(calls.map((call) => [call.id, call]));
    const records: ToolCallRecord[] = [];
    for (const message of toolMessages) {
      const call = callsById.get(message.tool_call_id)!;
      // Keep lookup results in messages, but avoid nesting history inside itself.
      if (call.name === HISTORY_TOOL) {
        continue;
      }
      records.push({
        tool_name: call.name,
        tool_args: { ...call.args },
        // Record the actual output, including handled error messages.
        result: message.text,
        // This is the record creation time, with the local UTC offset.
        timestamp: localTimestamp(),
      });
    }

    // Return only this batch; reducers merge messages and bounded history.
    // A paused batch returns nothing. On resume, cached task results are reused
    // and its requests are counted once when the whole node completes.
    const updates: AgentStateUpdate = {
      messages: toolMessages,
      tool_history: records,
      tool_calls_this_turn: overLimit ? used : used + requested,
    };
    const loaded = toolMessages
      .filter((message) => message.name === "load_skill" && message.status === "success")
      .map((message) => (message.artifact as { skill_name: string }).skill_name);
    if (loaded.length > 0) {
      // Return only accepted names; the State reducer merges and bounds them.
      updates.active_skills = loaded;
    }
    if (draftCalls.length > 0) {
      // A failed replacement request must not leave an older proposal active.
      updates.todo_draft = null;
    }
    if (overLimit) {
      // Append only after recording ToolMessages: this is a final reply,
      // not another tool result or another model call.
      updates.messages = [
        ...toolMessages,
        new AIMessage(
          "This batch exceeds the remaining tool-call budget " +
            `(${used}/${this.agentConfig.maxToolCallsPerTurn} used; ` +
            `${requested} requested). No tools in this batch were executed. ` +
            "Earlier completed work was kept. Send a new message to continue.",
        ),
      ];
    }
    return updates;
  };
}

/** Finish a budget rejection, generate an accepted draft, or continue ReAct. */
export function routeAfterTools(state: AgentStateValue): "draft" | "model" | typeof END {
  const message = state.messages.at(-1);
  // Normal execution ends with a ToolMessage for the model to read. When a
  // batch exceeds its budget, tools() instead appends a code-generated final
  // AIMessage after the declined ToolMessages. End that turn here; routing it
  // back to model would make an unnecessary call after we already explained the stop.
  if (message !== undefined && AIMessage.isInstance(message) && !message.tool_calls?.length) {
    return END;
  }
  if (
    message !== undefined &&
    ToolMessage.isInstance(message) &&
    message.name === "generate_todo_draft" &&
    message.status === "success"
  ) {
    return "draft";
  }
  return "model";
}
