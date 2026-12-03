/** Export tool-call hooks and compose approval outside execution observation. */

import type { ToolMessage } from "@langchain/core/messages";

import { approveToolCall } from "./approval.js";
import { handleToolError, observeToolCall } from "./tool-execution.js";
import type { ToolCallHandler, ToolCallRequest } from "./types.js";

/** Run approval outside observation, so timing starts only after approval. */
export function toolCallMiddleware(
  request: ToolCallRequest,
  execute: ToolCallHandler,
): Promise<ToolMessage> {
  const observe: ToolCallHandler = (approved) => observeToolCall(approved, execute);
  return approveToolCall(request, observe);
}

export { approveToolCall, handleToolError, observeToolCall };
export type { ToolApprovalDecision, ToolApprovalRequest } from "./approval.js";
export type { AppTool, ToolCallHandler, ToolCallRequest } from "./types.js";
