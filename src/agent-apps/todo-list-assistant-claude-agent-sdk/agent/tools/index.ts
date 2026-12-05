/** Assemble the local tools and serve them to Claude Code in this process. */

import {
  createSdkMcpServer,
  type McpSdkServerConfigWithInstance,
} from "@anthropic-ai/claude-agent-sdk";

import { calculateTool } from "./calculator.js";
import { createPlanTools } from "./plans.js";
import { getCurrentTimeTool } from "./time.js";

/** The server key; Claude Code names each tool mcp__<server>__<tool>. */
export const SERVER_NAME = "todo";

/** The in-process server and the model-facing names of its tools. */
export interface ToolServer {
  readonly server: McpSdkServerConfigWithInstance;
  /** mcp__todo__<tool> for every local tool; the options pre-approve them. */
  readonly names: string[];
}

/**
 * Serve the tools from an in-process MCP server: no port and no HTTP. Claude
 * Code calls each handler back inside this process over the SDK's control
 * channel. `plansDatabase` is the SQLite file the plan tools read and write.
 */
export function createToolServer(plansDatabase: string): ToolServer {
  const tools = [getCurrentTimeTool, calculateTool, ...createPlanTools(plansDatabase)];
  return {
    server: createSdkMcpServer({ name: SERVER_NAME, version: "0.1.0", tools }),
    names: tools.map((item) => `mcp__${SERVER_NAME}__${item.name}`),
  };
}
