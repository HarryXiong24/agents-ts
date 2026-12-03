/** Application paths, environment loading, and assembly of typed settings. */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { parse as parseDotenv } from "dotenv";

import { AGENT_CONFIG, type AgentConfig } from "./agent.js";
import { parseMcpConfig, type McpConfig } from "./mcp.js";
import { parseModelConfig, type EnvValues, type ModelConfig } from "./model.js";

/** This application's directory; every path below stays inside it. */
export const APP_DIR = path.resolve(import.meta.dirname, "..");
export const ENV_FILE = path.join(APP_DIR, ".env");
export const DATA_DIR = path.join(APP_DIR, "data");
/** Trusted, version-controlled skill directories, separate from ignored data. */
export const SKILLS_DIR = path.join(APP_DIR, "skills");
/** Local MCP server list; ignored by Git because commands and URLs are personal. */
export const MCP_FILE = path.join(APP_DIR, "mcp.json");

/** Model, Agent and MCP settings assembled from one local configuration snapshot. */
export interface AppConfig {
  readonly model: ModelConfig;
  readonly agent: AgentConfig;
  readonly mcp: McpConfig;
}

/**
 * Read one local file without parent searches, interpolation or process.env changes.
 * A missing file reads as empty, so model validation reports the missing key.
 */
export function readEnv(envFile: string = ENV_FILE): EnvValues {
  if (!existsSync(envFile)) {
    return {};
  }
  return parseDotenv(readFileSync(envFile, "utf8"));
}

/** Load model values and MCP servers locally; Agent settings are defined in code. */
export function loadConfig(options: { envFile?: string; mcpFile?: string } = {}): AppConfig {
  const envFile = options.envFile ?? ENV_FILE;
  const env = readEnv(envFile);
  return {
    model: parseModelConfig(env, envFile),
    agent: AGENT_CONFIG,
    // ${NAME} placeholders in mcp.json resolve from this same local .env.
    mcp: parseMcpConfig(options.mcpFile ?? MCP_FILE, env),
  };
}
