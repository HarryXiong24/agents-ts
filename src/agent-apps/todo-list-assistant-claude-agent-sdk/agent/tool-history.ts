/**
 * Recent tool executions of each conversation, in the application's own SQLite file.
 *
 * Claude Code's transcript already contains every tool request and result, but
 * it is not a history the application can rely on: after a summary,
 * getSessionMessages() returns only the messages after the boundary, so older
 * tool calls disappear from it. The records here are kept apart from the
 * transcript, so a summary never removes them.
 *
 * The hooks in hooks.ts write the records after each tool call, and the
 * get_tool_history tool reads them. Both use one ToolHistory bound to the
 * selected conversation, so records of other conversations are never mixed in.
 */

import Database from "better-sqlite3";

import { StorageError } from "./errors.js";

/**
 * One tool execution as the model sees it. The JSON keys match the Python
 * application's records, so the names are snake_case.
 */
interface ToolCallRecord {
  /** The tool's own name, such as save_todo (without Claude Code's mcp__todo__ prefix). */
  readonly tool_name: string;
  /** The arguments the model requested. */
  readonly tool_args: unknown;
  /** The text the tool returned, including an error message when it failed. */
  readonly result: string;
  /** When the record was written: local time with its UTC offset. */
  readonly timestamp: string;
}

/** Only this many of the latest records are kept for each conversation. */
const TOOL_HISTORY_LIMIT = 10;

/** The history database cannot be opened, read or written. */
export class ToolHistoryStorageError extends StorageError {
  override name = "ToolHistoryStorageError";
}

/**
 * One row per record. `id` grows with every insert, so ordering by it gives the
 * order in which tools finished. Arguments are stored as JSON text.
 */
const CREATE_TABLE = `
  CREATE TABLE IF NOT EXISTS tool_history (
    id INTEGER PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    tool_name TEXT NOT NULL,
    tool_args TEXT NOT NULL,
    result TEXT NOT NULL,
    timestamp TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS tool_history_conversation
    ON tool_history (conversation_id, id)`;

/** Format a time like 2026-12-07T21:30:05.123-08:00 (local time and its offset). */
function localTimestamp(now: Date = new Date()): string {
  const pad = (value: number, width = 2) => String(value).padStart(width, "0");
  // getTimezoneOffset() is minutes behind UTC, so -480 means UTC+08:00.
  const offset = -now.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  return (
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}` +
    `T${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}` +
    `.${pad(now.getMilliseconds(), 3)}` +
    `${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`
  );
}

/**
 * Run `work` in one transaction on a fresh connection, as memory.ts does for
 * todos: nothing stays open between tool calls.
 */
function withDatabase<T>(file: string, work: (db: Database.Database) => T): T {
  let db: Database.Database;
  try {
    db = new Database(file, { timeout: 5_000 });
  } catch (error) {
    throw new ToolHistoryStorageError(
      `The tool history database cannot be opened: ${(error as Error).message}`,
    );
  }
  try {
    db.exec(CREATE_TABLE);
    return db.transaction(() => work(db))();
  } catch (error) {
    if (error instanceof Database.SqliteError) {
      throw new ToolHistoryStorageError(`The tool history database failed: ${error.message}`);
    }
    throw error;
  } finally {
    db.close();
  }
}

/** The tool history of one conversation. */
export class ToolHistory {
  constructor(
    /** The SQLite file shared by all conversations' records. */
    private readonly file: string,
    /** Claude Code's session ID of the selected conversation. */
    private readonly conversationId: string,
  ) {}

  /**
   * Add one record and drop this conversation's records beyond the newest ten,
   * in the same transaction. The timestamp is taken now, when the record is made.
   */
  record(toolName: string, toolArgs: unknown, result: string): void {
    withDatabase(this.file, (db) => {
      db.prepare(
        `INSERT INTO tool_history (conversation_id, tool_name, tool_args, result, timestamp)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(
        this.conversationId,
        toolName,
        JSON.stringify(toolArgs ?? {}),
        result,
        localTimestamp(),
      );
      // OFFSET skips the newest ten; every older row of this conversation is deleted.
      db.prepare(
        `DELETE FROM tool_history WHERE id IN (
           SELECT id FROM tool_history WHERE conversation_id = ?
           ORDER BY id DESC LIMIT -1 OFFSET ?)`,
      ).run(this.conversationId, TOOL_HISTORY_LIMIT);
    });
  }

  /**
   * record(), but a storage failure is printed instead of thrown: a missing
   * record must not fail the user's turn.
   */
  tryRecord(toolName: string, toolArgs: unknown, result: string): void {
    try {
      this.record(toolName, toolArgs, result);
    } catch (error) {
      if (!(error instanceof ToolHistoryStorageError)) {
        throw error;
      }
      console.log(`Tool history: ${error.message}`);
    }
  }

  /** This conversation's records, oldest first; an empty list when there are none. */
  load(): ToolCallRecord[] {
    const rows = withDatabase(this.file, (db) =>
      db
        .prepare(
          `SELECT tool_name, tool_args, result, timestamp FROM tool_history
           WHERE conversation_id = ? ORDER BY id`,
        )
        .all(this.conversationId),
    ) as { tool_name: string; tool_args: string; result: string; timestamp: string }[];
    return rows.map((row) => ({ ...row, tool_args: JSON.parse(row.tool_args) as unknown }));
  }
}
