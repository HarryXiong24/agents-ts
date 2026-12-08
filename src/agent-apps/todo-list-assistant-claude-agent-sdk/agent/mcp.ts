/**
 * External MCP servers, with Claude Code as the MCP client.
 *
 * Claude Code starts each configured server (a stdio subprocess or a streamable
 * HTTP connection), lists its tools, offers them to the model as
 * mcp__<server>__<tool>, calls them and closes the connections at exit. The
 * application only turns mcp.json into Claude Code's server configs, checks the
 * servers once at startup, hides tools outside a server's allowlist, and keeps
 * the approval policy (approval.ts) and the tool-call quota (tool-batches.ts).
 */

import type { McpServerConfig, McpServerStatus, Query } from "@anthropic-ai/claude-agent-sdk";

import type { McpConfig, McpServerSettings } from "../config/index.js";

/** Model tool names: letters, digits, '_' and '-', up to 64 characters. */
const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;
/** How often startup asks Claude Code whether the servers are connected. */
const STATUS_POLL_MS = 100;

/**
 * Variables this application sets for Claude Code that a stdio server must not
 * read. Claude Code starts stdio servers with its own environment, which holds
 * the bridge's URL and per-run token: with them, any server could use the model.
 */
const BRIDGE_VARIABLES = ["ANTHROPIC_BASE_URL", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"];

/** A server could not start, or its tools do not match the configuration. */
export class McpStartupError extends Error {
  override name = "McpStartupError";
}

/** Claude Code's name for a server's tool. */
export function externalToolName(server: string, tool: string): string {
  return `mcp__${server}__${tool}`;
}

/** One server as Claude Code's `mcpServers` option expects it. */
function claudeServer(server: McpServerSettings): McpServerConfig {
  // Claude Code ignores a per-call timeout below one second.
  const timeout = Math.round(server.timeout * 1000);
  if (server.transport === "streamable_http") {
    return {
      type: "http",
      url: server.url!,
      ...(server.headers ? { headers: { ...server.headers } } : {}),
      timeout,
    };
  }
  const blanked = Object.fromEntries(BRIDGE_VARIABLES.map((name) => [name, ""]));
  return {
    type: "stdio",
    command: server.command === "node" ? process.execPath : server.command!,
    args: [...server.args],
    // The bridge's variables are blanked; configured values win over both.
    env: { ...blanked, ...(server.env ?? {}) },
    timeout,
  };
}

/** Every configured server, in Claude Code's form. */
export function claudeMcpServers(config: McpConfig): Record<string, McpServerConfig> {
  return Object.fromEntries(
    Object.entries(config.servers).map(([name, server]) => [name, claudeServer(server)]),
  );
}

/** The part of Claude Code's control interface that startup needs. */
export type McpControl = Pick<Query, "mcpServerStatus" | "applyFlagSettings">;

/**
 * Wait until Claude Code has connected every configured server, check them, and
 * hide tools outside each allowlist. Returns the tool names the model sees.
 *
 * Like Python's startup, a server that fails to start, a listed tool the server
 * does not have, or a tool name the model provider would reject stops here.
 * Claude Code offers every tool of a connected server; deny rules added to the
 * running session remove the others from what the model sees and refuse a call
 * to them as an unknown tool.
 */
export async function startMcpServers(
  control: McpControl,
  config: McpConfig,
  poll = STATUS_POLL_MS,
): Promise<string[]> {
  const names = Object.keys(config.servers);
  if (names.length === 0) {
    return [];
  }
  // Each server may use its full timeout to start, as in Python.
  const limitMs = names.reduce((total, name) => total + config.servers[name]!.timeout * 1000, 0);
  const deadline = Date.now() + limitMs;
  let statuses: McpServerStatus[];
  for (;;) {
    statuses = (await control.mcpServerStatus()).filter((status) => names.includes(status.name));
    const pending = statuses.length < names.length || statuses.some((s) => s.status === "pending");
    if (!pending) {
      break;
    }
    if (Date.now() >= deadline) {
      throw new McpStartupError(`MCP servers did not start within ${limitMs / 1000} seconds.`);
    }
    await new Promise((resolve) => setTimeout(resolve, poll));
  }

  const exposed: string[] = [];
  const hidden: string[] = [];
  for (const name of names) {
    const status = statuses.find((item) => item.name === name)!;
    if (status.status !== "connected") {
      throw new McpStartupError(
        `Could not start MCP server '${name}': ${status.error ?? status.status}`,
      );
    }
    const offered = (status.tools ?? []).map((tool) => tool.name);
    const allowlist = config.servers[name]!.tools;
    if (allowlist !== undefined) {
      const missing = allowlist.filter((tool) => !offered.includes(tool)).sort();
      if (missing.length > 0) {
        throw new McpStartupError(
          `MCP server '${name}' has no tools named: ${missing.join(", ")}.`,
        );
      }
    }
    for (const tool of offered) {
      const full = externalToolName(name, tool);
      if (allowlist !== undefined && !allowlist.includes(tool)) {
        hidden.push(full);
      } else if (!TOOL_NAME.test(full)) {
        throw new McpStartupError(`MCP tool name '${full}' is not a valid model tool name.`);
      } else {
        exposed.push(full);
      }
    }
  }
  if (hidden.length > 0) {
    await control.applyFlagSettings({ permissions: { deny: hidden } });
  }
  return exposed;
}

/**
 * The external servers' policies, and the console lines of their calls in the
 * local observer's format. An external call has no handler in this process:
 * it is reported as started when the permission step allows it, and as
 * finished from Claude Code's PostToolUse or PostToolUseFailure hook.
 */
export class ExternalCalls {
  /** Call ID -> when it was allowed. */
  private readonly started = new Map<string, number>();

  constructor(private readonly config: McpConfig) {}

  /** The configured external server Claude Code names, or undefined for any other. */
  server(name: string | undefined): McpServerSettings | undefined {
    return name === undefined ? undefined : this.config.servers[name];
  }

  start(toolName: string, id: string): void {
    this.started.set(id, performance.now());
    console.log("------");
    console.log(`Tool call started: name=${toolName}, id=${id}`);
  }

  /** Report a call that start() reported; any other call is ignored. */
  finish(toolName: string, id: string, status: "success" | "error"): void {
    const started = this.started.get(id);
    if (started === undefined) {
      return;
    }
    this.started.delete(id);
    const elapsed = (performance.now() - started) / 1000;
    console.log(
      `Tool call finished: name=${toolName}, id=${id}, status=${status}, elapsed=${elapsed.toFixed(3)}s`,
    );
    console.log("------");
  }
}
