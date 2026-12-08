/**
 * A stdio MCP server for the tests only: it reports one environment variable,
 * waits, or fails, so the tests can see what Claude Code passes to an external
 * server and how it reports a slow or failing one.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const server = new McpServer({ name: "fixture", version: "0.0.0" });

server.registerTool(
  "env_value",
  {
    description: "Return one environment variable of this server.",
    inputSchema: { name: z.string() },
  },
  ({ name }) =>
    Promise.resolve({
      content: [{ type: "text" as const, text: JSON.stringify(process.env[name] ?? null) }],
    }),
);

server.registerTool(
  "wait",
  { description: "Answer after ms milliseconds.", inputSchema: { ms: z.number() } },
  ({ ms }) =>
    new Promise((resolve) =>
      setTimeout(() => resolve({ content: [{ type: "text" as const, text: "done" }] }), ms),
    ),
);

server.registerTool("fail", { description: "Always fail." }, () => {
  throw new Error("fixture failure");
});

await server.connect(new StdioServerTransport());
