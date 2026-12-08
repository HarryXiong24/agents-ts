/** MCP server settings parsed from the application-local mcp.json file. */

import { existsSync, readFileSync } from "node:fs";

import { z } from "zod";

import type { EnvValues } from "./model.js";

/** Server names become tool-name parts, so keep them provider-safe. */
const SERVER_NAME = /^[a-z0-9]+(?:[_-][a-z0-9]+)*$/;
/** The application's own in-process server; an external server cannot use it. */
const RESERVED_SERVER_NAME = "todo";
const PLACEHOLDER = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

/**
 * One server: how to connect, which tools to expose, and the approval policy.
 * There is no `cwd`: Claude Code starts every stdio server in its own working
 * directory, data/workspace.
 */
const serverSchema = z
  .strictObject({
    transport: z.enum(["stdio", "streamable_http"]).default("stdio"),
    // stdio: the literal command "node" means the Node.js running this app.
    command: z.string().min(1).optional(),
    args: z.array(z.string()).default([]),
    env: z.record(z.string(), z.string()).optional(),
    // streamable_http
    url: z.string().min(1).optional(),
    headers: z.record(z.string(), z.string()).optional(),
    // Optional allowlist of the server's own tool names; absent exposes all tools.
    tools: z.array(z.string()).optional(),
    // External tools may have side effects, so approval is on unless disabled.
    require_approval: z.boolean().default(true),
    // Seconds allowed for one tool call; starting the server uses the same limit.
    timeout: z.number().positive().max(600).default(30),
  })
  .superRefine((server, context) => {
    const issue = (message: string) => context.addIssue({ code: "custom", message });
    if (server.transport === "stdio") {
      if (!server.command) issue("stdio servers need a command.");
      if (server.url || server.headers) issue("stdio servers do not use url or headers.");
    } else {
      if (!server.url) issue("streamable_http servers need a url.");
      if (server.command || server.args.length > 0 || server.env) {
        issue("streamable_http servers do not use command, args or env.");
      }
    }
  });

const configSchema = z.strictObject({
  mcpServers: z
    .record(z.string(), serverSchema)
    .default({})
    .superRefine((servers, context) => {
      for (const name of Object.keys(servers)) {
        if (!SERVER_NAME.test(name)) {
          context.addIssue({
            code: "custom",
            message: `MCP server name '${name}' must use lowercase letters, digits, and single '_' or '-' separators.`,
          });
        } else if (name === RESERVED_SERVER_NAME) {
          context.addIssue({
            code: "custom",
            message: `MCP server name '${name}' is reserved for this application's own tools.`,
          });
        }
      }
    }),
});

export type McpServerSettings = z.infer<typeof serverSchema>;

/** All configured servers; an absent mcp.json means none. */
export interface McpConfig {
  readonly servers: Readonly<Record<string, McpServerSettings>>;
}

/** Replace ${NAME} in every string with a value from the local .env only. */
function substitute(value: unknown, env: EnvValues, source: string): unknown {
  if (typeof value === "string") {
    return value.replace(PLACEHOLDER, (_, name: string) => {
      const found = env[name];
      if (!found) {
        throw new Error(
          `${source} uses \${${name}}, which is not set in the application-local .env.`,
        );
      }
      return found;
    });
  }
  if (Array.isArray(value)) {
    return value.map((item) => substitute(item, env, source));
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, substitute(item, env, source)]),
    );
  }
  return value;
}

/** Read mcp.json when present; secrets stay in .env and are referenced. */
export function parseMcpConfig(file: string, env: EnvValues): McpConfig {
  if (!existsSync(file)) {
    return { servers: {} };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`${file} is not valid JSON: ${(error as Error).message}`, { cause: error });
  }
  const parsed = configSchema.safeParse(substitute(raw, env, file));
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => (issue.path.length ? `${issue.path.join(".")}: ` : "") + issue.message)
      .join("; ");
    throw new Error(`${file} is not a valid MCP configuration: ${details}`);
  }
  return { servers: parsed.data.mcpServers };
}
