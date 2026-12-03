/** The MCP tool-result shape returned by every in-process tool handler. */

export interface ToolResult {
  [key: string]: unknown;
  content: { type: "text"; text: string }[];
  isError?: boolean;
}

/** A successful result: one text block the model reads. */
export function textResult(text: string): ToolResult {
  return { content: [{ type: "text", text }] };
}

/** A result the model reads as a failed call (MCP isError), not a crash. */
export function errorResult(text: string): ToolResult {
  return { content: [{ type: "text", text }], isError: true };
}
