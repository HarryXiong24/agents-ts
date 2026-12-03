/** SQLite checkpoint storage details and saved conversation queries. */

import path from "node:path";

import type { SqliteSaver } from "@langchain/langgraph-checkpoint-sqlite";

import { DATA_DIR } from "../config/index.js";

/** Resolve data files from application configuration, independent of this module. */
export const CHECKPOINTS_FILE = path.join(DATA_DIR, "todo_checkpoints.sqlite");

/** Read conversation IDs without loading all saved messages and checkpoints. */
export function listThreads(checkpointer: SqliteSaver): string[] {
  // The menu runs before the graph, so no graph writes share this connection yet.
  // SqliteSaver prepares its tables lazily; a new file may have no table at all.
  const exists = checkpointer.db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'checkpoints'")
    .get();
  if (exists === undefined) {
    return [];
  }
  const rows = checkpointer.db
    .prepare("SELECT DISTINCT thread_id FROM checkpoints ORDER BY thread_id")
    .all() as { thread_id: string }[];
  return rows.map((row) => row.thread_id);
}
