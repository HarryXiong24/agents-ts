/** Public configuration exports; importing this module does not load settings. */

export {
  claudeHome,
  loadConfig,
  loadPaths,
  plansDatabase,
  prepareDirectories,
  workspace,
  type AppConfig,
  type DataPaths,
} from "./app.js";

export type { ModelConfig } from "./model.js";
