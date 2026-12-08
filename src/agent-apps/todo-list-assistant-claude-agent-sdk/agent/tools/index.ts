/** Assemble the local tools and serve them to Claude Code in this process. */

import {
  createSdkMcpServer,
  type AnyZodRawShape,
  type McpSdkServerConfigWithInstance,
  type SdkMcpToolDefinition,
} from "@anthropic-ai/claude-agent-sdk";

import type { ActiveSkills } from "../active-skills.js";
import type { GenerateDraft } from "../draft.js";
import type { TodoDrafts } from "../drafts.js";
import { InputError, StorageError } from "../errors.js";
import type { Skills } from "../skills.js";
import type { ToolHistory } from "../tool-history.js";
import { TOOL_LIMIT_MESSAGE, type TurnControl } from "../turn-control.js";
import { calculateTool } from "./calculator.js";
import { createDraftTool } from "./draft.js";
import { createToolHistoryTool } from "./history.js";
import { END_TURN, errorResult, textResult } from "./result.js";
import { createSkillFileTool } from "./skills.js";
import { createTodoTools } from "./todos.js";
import { getCurrentTimeTool } from "./time.js";

/** The server key; Claude Code names each tool mcp__<server>__<tool>. */
export const SERVER_NAME = "todo";
const PREFIX = `mcp__${SERVER_NAME}__`;

/** A local tool's own name, such as delete_todo, from Claude Code's mcp__todo__delete_todo. */
export function localToolName(name: string): string {
  return name.startsWith(PREFIX) ? name.slice(PREFIX.length) : name;
}

/** The prefix of every input error the model reads, as in Python. */
const TOOL_INPUT_ERROR =
  "Tool input is invalid. Check the arguments before calling again, or explain the issue to the user.";

/**
 * Turn a tool's known errors into results, as Python's handle_tool_error does.
 *
 * An InputError becomes a failed result with Python's prefix, so the model can
 * correct the arguments. A StorageError is an operational failure: no retry
 * would help, so the turn stops on it, without a model call, and the console
 * ends the chat with Python's database message. Any other error is a bug and
 * continues to Claude Code unchanged. (Arguments that do not match a tool's
 * schema never reach the handler: the MCP layer rejects them first, with its
 * own message.)
 */
function handled<S extends AnyZodRawShape>(
  definition: SdkMcpToolDefinition<S>,
  turn: TurnControl,
): SdkMcpToolDefinition<S> {
  const handler: SdkMcpToolDefinition<S>["handler"] = async (args, extra) => {
    try {
      return await definition.handler(args, extra);
    } catch (error) {
      if (error instanceof InputError) {
        return errorResult(`${TOOL_INPUT_ERROR} Details: ${error.message}`);
      }
      if (error instanceof StorageError) {
        const message = `Database operation failed. Check the SQLite file or try again later. Details: ${error.message}`;
        turn.stop({ message, endsChat: true });
        // Claude Code ends a turn only on a successful result that asks for it.
        return { ...textResult(message), _meta: END_TURN };
      }
      throw error;
    }
  };
  return { ...definition, handler };
}

/**
 * Print when a tool call starts and finishes, with its status and elapsed time.
 *
 * Claude Code calls a handler only after the call is allowed, so this wrapper is
 * the inner layer: a call waiting for approval, or a rejected one, prints nothing
 * and its waiting time is not measured. The call ID comes from the request
 * metadata Claude Code sends with each in-process tool call.
 *
 * A call whose batch is over the turn's tool-call limit is neither run nor
 * observed: it returns Python's refusal and ends the turn, so no model call
 * follows. Every call of the batch does the same, and the console prints the
 * stop message the turn control recorded.
 *
 * Claude Code ends a turn only after the whole batch, so a call that follows a
 * stop in its batch (a database failure) is not run either: it returns the stop
 * message, as Python's batch ends at the exception.
 */
function observed<S extends AnyZodRawShape>(
  definition: SdkMcpToolDefinition<S>,
  turn: TurnControl,
): SdkMcpToolDefinition<S> {
  const handler: SdkMcpToolDefinition<S>["handler"] = async (args, extra) => {
    const meta = (extra as { _meta?: Record<string, unknown> } | undefined)?._meta;
    const callId = meta?.["claudecode/toolUseId"];
    const id = typeof callId === "string" ? callId : "unknown";
    if (!turn.admits(id)) {
      return { ...textResult(TOOL_LIMIT_MESSAGE), _meta: END_TURN };
    }
    const stop = turn.pendingStop;
    if (stop !== undefined) {
      return { ...textResult(stop.message), _meta: END_TURN };
    }
    console.log("------");
    console.log(`Tool call started: name=${definition.name}, id=${id}`);
    const started = performance.now();
    let status = "exception";
    try {
      // Run the tool exactly once and return its result unchanged.
      const result = await definition.handler(args, extra);
      // isError marks a failed call in the MCP protocol, not a business outcome.
      status = result.isError ? "error" : "success";
      return result;
    } finally {
      // Reported even when the handler throws; the error then continues to Claude Code.
      const elapsed = (performance.now() - started) / 1000;
      console.log(
        `Tool call finished: name=${definition.name}, id=${id}, status=${status}, elapsed=${elapsed.toFixed(3)}s`,
      );
      console.log("------");
    }
  };
  return { ...definition, handler };
}

/** What the local tools read and write besides their arguments. */
export interface LocalServices {
  /** The SQLite file of the saved todos. */
  readonly todosDatabase: string;
  /** The selected conversation's tool history, which get_tool_history reads. */
  readonly history: ToolHistory;
  /** The selected conversation's latest draft, which generate_todo_draft replaces. */
  readonly drafts: TodoDrafts;
  /** The separate structured-output query that proposes a draft. */
  readonly generateDraft: GenerateDraft;
  /** The current turn: its tool-call allowance and any stop a tool requests. */
  readonly turn: TurnControl;
  /** The skills from skills/ and the conversation's active ones; read_skill_file needs both. */
  readonly skills?: { readonly skills: Skills; readonly active: ActiveSkills };
}

/** The in-process server and the model-facing names of its tools. */
export interface ToolServer {
  readonly server: McpSdkServerConfigWithInstance;
  /** mcp__todo__<tool> for every local tool. */
  readonly names: string[];
}

/**
 * Serve the tools from an in-process MCP server: no port and no HTTP. Claude
 * Code calls each handler back inside this process over the SDK's control
 * channel.
 */
export function createToolServer(local: LocalServices): ToolServer {
  const [saveTodoTool, deleteTodoTool, listTodosTool] = createTodoTools(local.todosDatabase);
  // Errors are handled inside the observer, so a handled error is observed as status=error.
  const wrap = <S extends AnyZodRawShape>(definition: SdkMcpToolDefinition<S>) =>
    observed(handled(definition, local.turn), local.turn);
  const tools = [
    wrap(getCurrentTimeTool),
    wrap(calculateTool),
    wrap(saveTodoTool),
    wrap(deleteTodoTool),
    wrap(listTodosTool),
    wrap(createDraftTool(local.drafts, local.generateDraft)),
    wrap(createToolHistoryTool(local.history)),
    // As in Python, the skill tool exists only when there are skills.
    ...(local.skills && local.skills.skills.size > 0
      ? [wrap(createSkillFileTool(local.skills.skills, local.skills.active))]
      : []),
  ];
  return {
    server: createSdkMcpServer({ name: SERVER_NAME, version: "0.1.0", tools }),
    names: tools.map((item) => `${PREFIX}${item.name}`),
  };
}
