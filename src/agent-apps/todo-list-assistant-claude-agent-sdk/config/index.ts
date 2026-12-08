/** Public configuration exports; importing this module does not load settings. */

export {
  activeSkillsDatabase,
  claudeHome,
  loadConfig,
  loadPaths,
  todoDraftsDatabase,
  todosDatabase,
  toolHistoryDatabase,
  prepareDirectories,
  SKILLS_DIR,
  skillsPlugin,
  workspace,
  type AppConfig,
  type DataPaths,
} from "./app.js";

export { MAX_ACTIVE_SKILLS, TURN_LIMITS } from "./limits.js";
export type { McpConfig, McpServerSettings } from "./mcp.js";
export type { ModelConfig } from "./model.js";
export { DEFAULT_SUMMARY_TRIGGER_TOKENS, type SummaryConfig } from "./summary.js";
