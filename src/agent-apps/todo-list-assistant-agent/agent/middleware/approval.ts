/** Pause protected tool calls until explicit human approval is supplied. */

import { ToolMessage } from "@langchain/core/messages";
import { interrupt } from "@langchain/langgraph";

import { AGENT_CONFIG } from "../../config/index.js";
import type { ToolCallHandler, ToolCallRequest } from "./types.js";

/** The JSON value saved with an approval interrupt and shown by the console. */
export interface ToolApprovalRequest {
  kind: "tool_approval";
  tool_name: string;
  tool_call_id: string;
  args: Record<string, unknown>;
}

/** The only accepted resume value for an approval interrupt. */
export interface ToolApprovalDecision {
  approved: boolean;
}

/** Pause protected calls and continue only after an explicit boolean approval. */
export async function approveToolCall(
  request: ToolCallRequest,
  execute: ToolCallHandler,
): Promise<ToolMessage> {
  const call = request.toolCall;
  const metadata = request.tool?.metadata ?? {};
  // External tools use each server's approval policy; local policy still applies.
  const isProtected =
    AGENT_CONFIG.approvalTools.includes(call.name) ||
    (Boolean(metadata.mcp_server) && metadata.require_approval !== false);
  if (!isProtected) {
    return execute(request);
  }

  // JSON data is saved with the interrupt. Only console.ts reads terminal input.
  // The first run throws here and checkpoints the pause. On resume, this task
  // runs again from its start and interrupt() returns the value supplied by
  // new Command({ resume }).
  const decision: unknown = interrupt({
    kind: "tool_approval",
    tool_name: call.name,
    tool_call_id: call.id ?? "",
    args: call.args,
  } satisfies ToolApprovalRequest);
  if (
    decision === null ||
    typeof decision !== "object" ||
    typeof (decision as Partial<ToolApprovalDecision>).approved !== "boolean"
  ) {
    throw new TypeError("Approval requires an explicit boolean 'approved' value.");
  }
  if ((decision as ToolApprovalDecision).approved) {
    return execute(request);
  }

  // Complete the model's tool request even when execution is declined.
  return new ToolMessage({
    content:
      "The user rejected this tool call. It was not executed. Do not retry this operation without a new user request.",
    name: call.name,
    tool_call_id: call.id ?? "",
    status: "error",
  });
}
