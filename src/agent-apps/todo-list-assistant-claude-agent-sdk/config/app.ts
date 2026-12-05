/** Application paths, environment loading, and assembly of typed settings. */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { parse as parseDotenv } from "dotenv";

import { parseModelConfig, type EnvValues, type ModelConfig } from "./model.js";

/** This application's directory; every path below stays inside it. */
const APP_DIR = path.resolve(import.meta.dirname, "..");
const ENV_FILE = path.join(APP_DIR, ".env");
const DATA_DIR = path.join(APP_DIR, "data");

/** Where the application keeps its data; known before any model setting is read. */
export interface DataPaths {
  /** Claude Code's own files, its working directory and the plan database live here. */
  readonly dataDir: string;
}

export interface AppConfig extends DataPaths {
  readonly model: ModelConfig;
}

/** CLAUDE_CONFIG_DIR for this app: Claude Code's own files, never ~/.claude. */
export function claudeHome(config: DataPaths): string {
  return path.join(config.dataDir, "claude_home");
}

/** The CLI's working directory, so Claude Code never runs inside the repository. */
export function workspace(config: DataPaths): string {
  return path.join(config.dataDir, "workspace");
}

/** The SQLite database holding the saved study plans, shared by every conversation. */
export function plansDatabase(config: DataPaths): string {
  return path.join(config.dataDir, "study_plans.sqlite");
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

export function loadConfig(options: { envFile?: string; dataDir?: string } = {}): AppConfig {
  const envFile = options.envFile ?? ENV_FILE;
  return {
    ...loadPaths(options),
    model: parseModelConfig(readEnv(envFile), envFile),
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
