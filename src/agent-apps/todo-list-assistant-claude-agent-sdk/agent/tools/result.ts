/** The MCP tool-result shape returned by every in-process tool handler. */

interface ToolResult {
  [key: string]: unknown;
  content: { type: "text"; text: string }[];
  isError?: boolean;
}

/** A successful result: one text block the model reads. */
export function textResult(text: string): ToolResult {
  return { content: [{ type: "text", text }] };
}

/**
 * Result metadata that makes Claude Code end the turn on this result: it is the
 * turn's last message and no model call follows. Only a successful result can
 * end a turn; Claude Code ignores this on an error result.
 */
export const END_TURN = { "claude/endTurn": true };

/** A result the model reads as a failed call (MCP isError), not a crash. */
export function errorResult(text: string): ToolResult {
  return { content: [{ type: "text", text }], isError: true };
}
