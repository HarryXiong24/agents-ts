/** Observe tool execution and format recognized input failures. */

import { ToolMessage } from "@langchain/core/messages";
import { ToolInputParsingException } from "@langchain/core/tools";
import { isGraphBubbleUp } from "@langchain/langgraph";
import { ToolInvocationError, createMiddleware } from "langchain";

import { InputTypeError, InputValueError } from "../errors.js";
import { McpToolError, formatMcpError } from "../mcp.js";
import { TOOL_ERROR_MESSAGE } from "../prompts.js";

/**
 * Explain known input errors; rethrow control signals, storage errors and bugs.
 * The return value becomes the content of an error ToolMessage.
 */
export function handleToolError(error: unknown): string {
  if (isGraphBubbleUp(error)) {
    throw error;
  }
  if (error instanceof McpToolError) {
    // The server reported CallToolResult.isError; its text is data for the model.
    return formatMcpError(error);
  }
  let detail: string;
  if (
    // createAgent's tool node wraps a zod input failure in ToolInvocationError.
    ToolInvocationError.isInstance(error) ||
    error instanceof ToolInputParsingException ||
    error instanceof InputValueError ||
    error instanceof InputTypeError
  ) {
    detail = error.message;
  } else {
    // In particular, never turn a database failure into an instruction to
    // retry a write, or hide a programmer's generic TypeError.
    throw error;
  }
  return `${TOOL_ERROR_MESSAGE} Details: ${detail}`;
}

/** Observe one actual execution and format only explicit input errors. */
export function toolExecutionMiddleware() {
  return createMiddleware({
    name: "ToolExecutionMiddleware",
    wrapToolCall: async (request, handler) => {
      const call = request.toolCall;
      console.log(`Tool call started: name=${call.name}, id=${call.id}`);
      const started = performance.now();
      let status = "exception";
      try {
        let result;
        try {
          result = await handler(request);
        } catch (error) {
          // Only known input errors become model-visible failures; unknown
          // exceptions, storage faults and graph signals propagate.
          result = new ToolMessage({
            content: handleToolError(error),
            name: call.name,
            tool_call_id: call.id ?? "",
            status: "error",
          });
        }
        status = ToolMessage.isInstance(result) ? (result.status ?? "success") : "command";
        return result;
      } finally {
        const elapsed = (performance.now() - started) / 1000;
        console.log(
          `Tool call finished: name=${call.name}, id=${call.id}, status=${status}, elapsed=${elapsed.toFixed(3)}s`,
        );
      }
    },
  });
}
