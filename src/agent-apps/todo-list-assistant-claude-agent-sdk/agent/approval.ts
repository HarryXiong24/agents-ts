/**
 * Human approval for protected tool calls, through Claude Code's permission step.
 *
 * Before Claude Code runs a tool it decides whether the call may run, in this
 * order: PreToolUse hooks, then permission rules (an `allowedTools` entry
 * pre-approves a tool), then the permission mode, and only for a call nothing
 * has decided yet, the `canUseTool` callback. The options pre-approve nothing,
 * so every call reaches the callback below: it first applies the batch rules
 * (tool-batches.ts), then allows unprotected calls at once and asks the human
 * about the protected ones: delete_todo, and every tool of an external MCP
 * server whose require_approval is not false. Claude Code's Skill tool is
 * pre-approved by the `skills` option; a PreToolUse hook sends it here anyway,
 * so the batch rules count and check skill loads too. (Pre-approving the other tools
 * in `allowedTools` would also work, but the SDK warns that such rules shadow
 * the callback, so one decision point is kept.)
 *
 * The callback runs in this process while Claude Code waits inside the turn.
 * Only an allowed call reaches the tool handler; a denied one is never executed.
 */

import type { CanUseTool, PermissionResult } from "@anthropic-ai/claude-agent-sdk";

import type { ExternalCalls } from "./mcp.js";
import { SKILL_TOOL_NAME } from "./skills.js";
import type { ToolHistory } from "./tool-history.js";
import { localToolName } from "./tools/index.js";
import { TOOL_LIMIT_MESSAGE } from "./turn-control.js";

/** Tools that run only after a human approves the call. An empty list disables approval. */
const APPROVAL_TOOLS: readonly string[] = ["delete_todo"];

/** One protected call as the console shows it. */
export interface ApprovalRequest {
  /** A local tool's own name, such as delete_todo, or an external mcp__<server>__<tool>. */
  readonly toolName: string;
  /** Claude Code's ID for this call, the same one its result will carry. */
  readonly toolUseId: string;
  readonly args: Record<string, unknown>;
}

/** approve runs the call, reject refuses it, exit refuses it and stops the turn. */
export type Decision = "approve" | "reject" | "exit";

/** The console's side: show the request and wait for the human's decision. */
export type AskHuman = (request: ApprovalRequest) => Promise<Decision>;

/**
 * The batch rules' verdict on one call, before approval: refuse it with a
 * message, let it through to be refused by its tool wrapper because its batch
 * is over the tool-call limit, or undefined to go on to approval.
 */
export type BatchVerdict = { readonly refuse: string } | { readonly overLimit: true } | undefined;

/** Judge a call, given the tool's own name, the arguments and the call ID. */
export type BatchRules = (
  toolName: string,
  input: Record<string, unknown>,
  toolUseId: string,
) => BatchVerdict;

/** What the model reads when the human rejects a call; it is also the call's history record. */
const REJECTED_MESSAGE =
  "The user rejected this tool call. It was not executed. Do not retry this operation without a new user request.";

/** The history record of a call the human left undecided. */
const LEFT_MESSAGE = "The user stopped the turn without deciding. It was not executed.";

/**
 * Build the canUseTool callback. A rejected call never reaches the tool, so no
 * PostToolUse hook sees it; its refusal is recorded here instead, which keeps
 * rejected requests in the tool history as the Python application does.
 */
export function approvalCallback(
  askHuman: AskHuman,
  history: ToolHistory,
  rules: BatchRules = () => undefined,
  external?: ExternalCalls,
): CanUseTool {
  return async (toolName, input, { toolUseID, mcpServer }): Promise<PermissionResult> => {
    const name = localToolName(toolName);
    // This process's own server ("sdk"), or an external server from mcp.json.
    const local = mcpServer?.source === "sdk" && name !== toolName;
    const server =
      local || mcpServer?.source === "sdk" ? undefined : external?.server(mcpServer?.name);
    // Claude Code's Skill tool, sent here by a PreToolUse hook (hooks.ts) so
    // that the batch rules apply to it; it never needs approval.
    const skill = toolName === SKILL_TOOL_NAME && mcpServer === undefined;
    if (!local && server === undefined && !skill) {
      return { behavior: "deny", message: "This tool is not available here." };
    }
    const allow = (): PermissionResult => {
      // An external call or a skill load runs next, in Claude Code; a local one reports itself.
      if (!local) {
        external?.start(name, toolUseID);
      }
      return { behavior: "allow", updatedInput: input };
    };
    const verdict = rules(name, input, toolUseID);
    if (verdict !== undefined && "refuse" in verdict) {
      // Refused before anyone is asked; the rules recorded it.
      return { behavior: "deny", message: verdict.refuse };
    }
    if (verdict !== undefined && local) {
      // Over the tool-call limit: let through without asking. The tool wrapper
      // refuses it without running it and ends the turn. A denial here would
      // also refuse it, but Claude Code would then ask the model again.
      return { behavior: "allow", updatedInput: input };
    }
    if (verdict !== undefined) {
      // An external tool or a skill load has no wrapper of ours, so the refusal
      // also stops the turn here: interrupt ends it without another model call.
      history.tryRecord(name, input, TOOL_LIMIT_MESSAGE);
      return { behavior: "deny", message: TOOL_LIMIT_MESSAGE, interrupt: true };
    }
    const protectedCall = local
      ? APPROVAL_TOOLS.includes(name)
      : server !== undefined && server.require_approval;
    if (!protectedCall) {
      return allow();
    }
    const decision = await askHuman({ toolName: name, toolUseId: toolUseID, args: input });
    if (decision === "approve") {
      return allow();
    }
    if (decision === "reject") {
      history.tryRecord(name, input, REJECTED_MESSAGE);
      return { behavior: "deny", message: REJECTED_MESSAGE };
    }
    // interrupt also ends the turn. Claude Code then gives the model its own
    // "the user doesn't want to proceed" result instead of this message.
    history.tryRecord(name, input, LEFT_MESSAGE);
    return { behavior: "deny", message: LEFT_MESSAGE, interrupt: true };
  };
}
