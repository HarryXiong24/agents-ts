/** Observe individual tool executions and format recognized input errors. */

import { type ToolMessage } from "@langchain/core/messages";
import { ToolInputParsingException } from "@langchain/core/tools";
import { isGraphBubbleUp } from "@langchain/langgraph";

import { InputTypeError, InputValueError } from "../errors.js";
import { McpToolError, formatMcpError } from "../mcp.js";
import { TOOL_ERROR_MESSAGE } from "../prompts.js";
import type { ToolCallHandler, ToolCallRequest } from "./types.js";

/**
 * Explain known input errors; rethrow control signals, storage errors and bugs.
 * The return value becomes the content of an error ToolMessage.
 */
export function handleToolError(error: unknown): string {
  // An interrupt must reach LangGraph so it can checkpoint the pending approval
  // instead of being reported as a tool failure.
  if (isGraphBubbleUp(error)) {
    throw error;
  }
  if (error instanceof McpToolError) {
    // The server reported CallToolResult.isError; its text is data for the model.
    return formatMcpError(error);
  }
  let detail: string;
  if (error instanceof ToolInputParsingException) {
    // Zod rejected the model's arguments before the tool function ran.
    detail = error.message;
  } else if (error instanceof InputValueError || error instanceof InputTypeError) {
    detail = error.message;
  } else {
    // In particular, never turn a database failure into an instruction to
    // retry a write, or hide a programmer's generic TypeError.
    throw error;
  }
  return `${TOOL_ERROR_MESSAGE} Details: ${detail}`;
}

/** Print a tool call's name, ID, result status, and elapsed execution time. */
export async function observeToolCall(
  request: ToolCallRequest,
  execute: ToolCallHandler,
): Promise<ToolMessage> {
  // execute(request) continues execution; this wrapper is not a model-facing tool.
  const { name, id } = request.toolCall;
  console.log("------");
  console.log(`Tool call started: name=${name}, id=${id}`);
  const started = performance.now();
  let status = "exception";
  try {
    // Execute exactly once and return the original result object.
    const result = await execute(request);
    // ToolMessage.status describes the tool protocol, not business success.
    status = result.status ?? "success";
    return result;
  } finally {
    // Always report completion, then let any exception continue to the caller.
    // Local variables keep each call's timing and status independent.
    const elapsed = (performance.now() - started) / 1000;
    console.log(
      `Tool call finished: name=${name}, id=${id}, status=${status}, elapsed=${elapsed.toFixed(3)}s`,
    );
    console.log("------");
  }
}
