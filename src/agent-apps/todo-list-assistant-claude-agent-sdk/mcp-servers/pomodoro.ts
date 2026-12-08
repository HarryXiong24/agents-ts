/**
 * A small stdio MCP server that splits a duration into pomodoro blocks.
 *
 * Run with: node --import tsx mcp-servers/pomodoro.ts (mcp.example.json does).
 * It has no side effects and needs no network access. It is a separate program:
 * the application never imports it, and Claude Code starts it as a subprocess.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const server = new McpServer({ name: "pomodoro", version: "0.1.0" });

/** Check one range; a thrown error reaches the client as an isError result. */
function requireRange(name: string, value: number, low: number, high: number): void {
  if (value < low || value > high) {
    throw new Error(`${name} must be between ${low} and ${high}.`);
  }
}

server.registerTool(
  "plan_pomodoros",
  {
    description: `Split a todo duration into focus blocks separated by short breaks.

minutes is the total focus time (1-1440). focus_minutes (5-90) is one block;
break_minutes (0-30) is the pause between blocks. Breaks are added on top.`,
    inputSchema: {
      minutes: z.number().int(),
      focus_minutes: z.number().int().default(25),
      break_minutes: z.number().int().default(5),
    },
  },
  ({ minutes, focus_minutes: focus, break_minutes: pause }) => {
    requireRange("minutes", minutes, 1, 1440);
    requireRange("focus_minutes", focus, 5, 90);
    requireRange("break_minutes", pause, 0, 30);
    const full = Math.floor(minutes / focus);
    const rest = minutes % focus;
    const blocks = [...Array<number>(full).fill(focus), ...(rest ? [rest] : [])];
    const breaks = blocks.length - 1;
    const total = minutes + breaks * pause;
    const text =
      `${blocks.length} focus blocks (${blocks.join(", ")} minutes) ` +
      `with ${breaks} breaks of ${pause} minutes; ` +
      `${total} minutes including breaks.`;
    return Promise.resolve({ content: [{ type: "text" as const, text }] });
  },
);

await server.connect(new StdioServerTransport());
