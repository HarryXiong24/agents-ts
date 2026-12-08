/** Application paths, environment loading, and assembly of typed settings. */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { parse as parseDotenv } from "dotenv";

import { parseMcpConfig, type McpConfig } from "./mcp.js";
import { parseModelConfig, type EnvValues, type ModelConfig } from "./model.js";
import { parseSummaryConfig, type SummaryConfig } from "./summary.js";

/** This application's directory; every path below stays inside it. */
const APP_DIR = path.resolve(import.meta.dirname, "..");
const ENV_FILE = path.join(APP_DIR, ".env");
/** Local MCP server list; ignored by Git because commands and URLs are personal. */
const MCP_FILE = path.join(APP_DIR, "mcp.json");
const DATA_DIR = path.join(APP_DIR, "data");
/** Trusted, version-controlled skill directories, separate from ignored data. */
export const SKILLS_DIR = path.join(APP_DIR, "skills");

/** Where the application keeps its data; known before any model setting is read. */
export interface DataPaths {
  /** Claude Code's own files, its working directory and the todo database live here. */
  readonly dataDir: string;
}

export interface AppConfig extends DataPaths {
  readonly model: ModelConfig;
  readonly summary: SummaryConfig;
  /** External MCP servers from mcp.json; none when the file is absent. */
  readonly mcp: McpConfig;
}

/**
 * CLAUDE_CONFIG_DIR for this app: Claude Code's own files, including the saved
 * conversation transcripts, never ~/.claude. Conversations from older directories
 * under data/ are not read.
 */
export function claudeHome(config: DataPaths): string {
  return path.join(config.dataDir, "todo_claude_home");
}

/** The CLI's working directory, so Claude Code never runs inside the repository. */
export function workspace(config: DataPaths): string {
  return path.join(config.dataDir, "workspace");
}

/** The SQLite database holding the saved todos, shared by every conversation. */
export function todosDatabase(config: DataPaths): string {
  return path.join(config.dataDir, "todos.sqlite");
}

/** The SQLite database holding each conversation's recent tool executions. */
export function toolHistoryDatabase(config: DataPaths): string {
  return path.join(config.dataDir, "tool_history.sqlite");
}

/** The SQLite database holding each conversation's latest validated todo draft. */
export function todoDraftsDatabase(config: DataPaths): string {
  return path.join(config.dataDir, "todo_drafts.sqlite");
}

/** The SQLite database holding each conversation's most recently loaded skills. */
export function activeSkillsDatabase(config: DataPaths): string {
  return path.join(config.dataDir, "active_skills.sqlite");
}

/**
 * The Claude Code plugin that carries the checked skills, rewritten at every
 * start from skills/ (agent/skills.ts).
 */
export function skillsPlugin(config: DataPaths): string {
  return path.join(config.dataDir, "todo_skills_plugin");
}

/**
 * Read one local file without parent searches, interpolation or process.env
 * changes. A missing file reads as empty, so model validation reports the key.
 */
function readEnv(envFile: string = ENV_FILE): EnvValues {
  return existsSync(envFile) ? parseDotenv(readFileSync(envFile, "utf8")) : {};
}

/** The data location alone: listing and choosing conversations needs no model key. */
export function loadPaths(options: { dataDir?: string } = {}): DataPaths {
  return { dataDir: options.dataDir ?? DATA_DIR };
}

export function loadConfig(
  options: { envFile?: string; dataDir?: string; mcpFile?: string } = {},
): AppConfig {
  const envFile = options.envFile ?? ENV_FILE;
  const env = readEnv(envFile);
  return {
    ...loadPaths(options),
    model: parseModelConfig(env, envFile),
    summary: parseSummaryConfig(env, envFile),
    // ${NAME} placeholders in mcp.json resolve from this same local .env.
    mcp: parseMcpConfig(options.mcpFile ?? MCP_FILE, env),
  };
}

/**
 * Create the data directories and point this process at Claude Code's files.
 *
 * The Claude Code subprocess gets CLAUDE_CONFIG_DIR through its options. The
 * SDK's session functions (listSessions, getSessionMessages) instead read the
 * saved transcripts from inside this process, and they look up the same
 * variable in process.env.
 */
export function prepareDirectories(config: DataPaths): void {
  for (const directory of [claudeHome(config), workspace(config)]) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
  }
  process.env.CLAUDE_CONFIG_DIR = claudeHome(config);
}
