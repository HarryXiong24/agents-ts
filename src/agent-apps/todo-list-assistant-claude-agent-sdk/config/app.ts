/** Application paths, environment loading, and assembly of typed settings. */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { parse as parseDotenv } from "dotenv";

import { parseModelConfig, type EnvValues, type ModelConfig } from "./model.js";

/** This application's directory; every path below stays inside it. */
export const APP_DIR = path.resolve(import.meta.dirname, "..");
export const ENV_FILE = path.join(APP_DIR, ".env");
export const DATA_DIR = path.join(APP_DIR, "data");

export interface AppConfig {
  readonly model: ModelConfig;
  /** Claude Code's own files and working directory live under this directory. */
  readonly dataDir: string;
}

/** CLAUDE_CONFIG_DIR for this app: Claude Code's own files, never ~/.claude. */
export function claudeHome(config: AppConfig): string {
  return path.join(config.dataDir, "claude_home");
}

/** The CLI's working directory, so Claude Code never runs inside the repository. */
export function workspace(config: AppConfig): string {
  return path.join(config.dataDir, "workspace");
}

/**
 * Read one local file without parent searches, interpolation or process.env
 * changes. A missing file reads as empty, so model validation reports the key.
 */
export function readEnv(envFile: string = ENV_FILE): EnvValues {
  return existsSync(envFile) ? parseDotenv(readFileSync(envFile, "utf8")) : {};
}

export function loadConfig(options: { envFile?: string; dataDir?: string } = {}): AppConfig {
  const envFile = options.envFile ?? ENV_FILE;
  return {
    model: parseModelConfig(readEnv(envFile), envFile),
    dataDir: options.dataDir ?? DATA_DIR,
  };
}

export function prepareDirectories(config: AppConfig): void {
  for (const directory of [claudeHome(config), workspace(config)]) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
  }
}
