/**
 * A small stdio MCP server that splits a duration into pomodoro blocks.
 *
 * Run with: node --import tsx mcp-servers/pomodoro.ts (from this app's directory).
 * It has no side effects and needs no network access.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

/** Plan the blocks; out-of-range values are errors the client sees as isError. */
export function planPomodoros(minutes: number, focusMinutes = 25, breakMinutes = 5): string {
  if (minutes < 1 || minutes > 1440) {
    throw new Error("minutes must be between 1 and 1440.");
  }
  if (focusMinutes < 5 || focusMinutes > 90) {
    throw new Error("focus_minutes must be between 5 and 90.");
  }
  if (breakMinutes < 0 || breakMinutes > 30) {
    throw new Error("break_minutes must be between 0 and 30.");
  }
  const full = Math.floor(minutes / focusMinutes);
  const rest = minutes % focusMinutes;
  const blocks = [...Array<number>(full).fill(focusMinutes), ...(rest ? [rest] : [])];
  const breaks = blocks.length - 1;
  const total = minutes + breaks * breakMinutes;
  return (
    `${blocks.length} focus blocks (${blocks.join(", ")} minutes) ` +
    `with ${breaks} breaks of ${breakMinutes} minutes; ` +
    `${total} minutes including breaks.`
  );
}

const server = new McpServer({ name: "pomodoro", version: "0.1.0" });

server.registerTool(
  "plan_pomodoros",
  {
    description: `Split a todo duration into focus blocks separated by short breaks.

minutes is the total focus time (1-1440). focus_minutes (5-90) is one block;
break_minutes (0-30) is the pause between blocks. Breaks are added on top.`,
    inputSchema: {
      minutes: z.int(),
      focus_minutes: z.int().default(25),
      break_minutes: z.int().default(5),
    },
  },
  ({ minutes, focus_minutes, break_minutes }) => {
    try {
      return {
        content: [{ type: "text", text: planPomodoros(minutes, focus_minutes, break_minutes) }],
      };
    } catch (error) {
      return { content: [{ type: "text", text: (error as Error).message }], isError: true };
    }
  },
);

if (import.meta.filename === process.argv[1]) {
  // stdout carries the protocol, so this server never logs to it.
  await server.connect(new StdioServerTransport());
}
