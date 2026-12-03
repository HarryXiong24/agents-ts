/** MCP server settings parsed from the application-local mcp.json file. */

import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { z } from "zod";

import type { EnvValues } from "./model.js";

/** Server names become tool-name prefixes, so keep them provider-safe. */
export const SERVER_NAME_PATTERN = /^[a-z0-9]+(?:[_-][a-z0-9]+)*$/;
const PLACEHOLDER = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

/** One server: how to connect, which tools to expose, and approval policy. */
export const McpServerConfigSchema = z
  .strictObject({
    transport: z.enum(["stdio", "streamable_http"]).default("stdio"),
    // stdio: the literal command "node" means the Node.js binary running this app.
    command: z.string().min(1).optional(),
    args: z.array(z.string()).default([]),
    // stdio servers receive only the SDK's safe default variables plus these.
    env: z.record(z.string(), z.string()).optional(),
    // A relative cwd resolves against this application's directory.
    cwd: z.string().optional(),
    // streamable_http
    url: z.string().optional(),
    headers: z.record(z.string(), z.string()).optional(),
    // Optional allowlist of the server's own tool names; absent exposes all tools.
    tools: z.array(z.string()).optional(),
    // External tools may have side effects, so approval is on unless disabled.
    require_approval: z.boolean().default(true),
    // Seconds allowed for one tool call; connecting uses the same limit.
    timeout: z.number().gt(0).lte(600).default(30),
  })
  .superRefine((server, ctx) => {
    if (server.transport === "stdio") {
      if (!server.command) {
        ctx.addIssue({ code: "custom", message: "stdio servers need a command." });
      }
      if (server.url !== undefined || server.headers !== undefined) {
        ctx.addIssue({ code: "custom", message: "stdio servers do not use url or headers." });
      }
    } else {
      if (!server.url) {
        ctx.addIssue({ code: "custom", message: "streamable_http servers need a url." });
      }
      if (
        server.command !== undefined ||
        server.args.length > 0 ||
        server.env !== undefined ||
        server.cwd !== undefined
      ) {
        ctx.addIssue({
          code: "custom",
          message: "streamable_http servers do not use command, args, env or cwd.",
        });
      }
    }
  });

export type McpServerConfig = z.infer<typeof McpServerConfigSchema>;

/** All configured servers; an absent mcp.json means none. */
export const McpConfigSchema = z.strictObject({
  mcpServers: z
    .record(z.string(), McpServerConfigSchema)
    .default({})
    .superRefine((servers, ctx) => {
      for (const name of Object.keys(servers)) {
        if (!SERVER_NAME_PATTERN.test(name)) {
          ctx.addIssue({
            code: "custom",
            message:
              `MCP server name ${JSON.stringify(name)} must use lowercase letters, ` +
              "digits, and single '_' or '-' separators.",
          });
        }
      }
    }),
});

export interface McpConfig {
  readonly servers: Readonly<Record<string, McpServerConfig>>;
}

/** Stdio connection values after resolving the literal "node" command and cwd. */
export interface StdioConnection {
  readonly transport: "stdio";
  readonly command: string;
  readonly args: string[];
  readonly env?: Record<string, string>;
  readonly cwd?: string;
}

export interface HttpConnection {
  readonly transport: "streamable_http";
  readonly url: string;
  readonly headers?: Record<string, string>;
}

/** Return the connection settings the MCP client transport needs. */
export function serverConnection(
  server: McpServerConfig,
  appDir: string,
): StdioConnection | HttpConnection {
  if (server.transport === "stdio") {
    const command = server.command === "node" ? process.execPath : server.command!;
    return {
      transport: "stdio",
      command,
      args: [...server.args],
      ...(server.env ? { env: { ...server.env } } : {}),
      ...(server.cwd !== undefined ? { cwd: path.resolve(appDir, server.cwd) } : {}),
    };
  }
  return {
    transport: "streamable_http",
    url: server.url!,
    ...(server.headers ? { headers: { ...server.headers } } : {}),
  };
}

/** Replace ${NAME} in strings with values from the local .env only. */
export function substitute(value: unknown, env: EnvValues, source: string): unknown {
  if (typeof value === "string") {
    return value.replace(PLACEHOLDER, (_match, name: string) => {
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
  if (!existsSync(file) || !statSync(file).isFile()) {
    return { servers: {} };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`${file} is not valid JSON: ${(error as Error).message}`, { cause: error });
  }
  const parsed = McpConfigSchema.safeParse(substitute(raw, env, file));
  if (!parsed.success) {
    throw new Error(`${file} is invalid: ${z.prettifyError(parsed.error)}`);
  }
  return { servers: parsed.data.mcpServers };
}
