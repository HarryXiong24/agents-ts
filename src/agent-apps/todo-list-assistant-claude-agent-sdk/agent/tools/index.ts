/** Assemble the local tools and serve them to Claude Code in this process. */

import {
  createSdkMcpServer,
  type McpSdkServerConfigWithInstance,
} from "@anthropic-ai/claude-agent-sdk";

import { calculateTool } from "./calculator.js";
import { getCurrentTimeTool } from "./time.js";

/** The server key; Claude Code names each tool mcp__<server>__<tool>. */
export const SERVER_NAME = "todo";

/** All local tools. Adding one here does not change anything else. */
export const TOOLS = [getCurrentTimeTool, calculateTool];

/** The model-facing names Claude Code uses for the local tools. */
export function toolNames(): string[] {
  return TOOLS.map((item) => `mcp__${SERVER_NAME}__${item.name}`);
}

/**
 * Serve the tools from an in-process MCP server: no port and no HTTP. Claude
 * Code calls each handler back inside this process over the SDK's control
 * channel.
 */
export function createToolServer(): McpSdkServerConfigWithInstance {
  return createSdkMcpServer({ name: SERVER_NAME, version: "0.1.0", tools: TOOLS });
}

export { calculate } from "./calculator.js";
export { formatLocalTime } from "./time.js";
