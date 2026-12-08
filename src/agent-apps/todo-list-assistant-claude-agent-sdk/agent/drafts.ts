/**
 * The latest validated todo draft of each conversation, in its own SQLite file.
 *
 * A draft is a proposal, not a saved todo: it never enters the todo database.
 * Python keeps it in the conversation's checkpointed state; Claude Code's
 * transcript has no field for application state, and a summary rewrites the
 * transcript, so the draft is kept here instead. It survives restarts and
 * summaries, and each new draft request replaces or clears it.
 */

import Database from "better-sqlite3";

import { StorageError } from "./errors.js";

import { todoDraftSchema, type TodoDraft } from "./schemas.js";

/** The drafts database cannot be opened, read or written. */
export class DraftStorageError extends StorageError {
  override name = "DraftStorageError";
}

const CREATE_TABLE = `
  CREATE TABLE IF NOT EXISTS todo_drafts (
    conversation_id TEXT PRIMARY KEY,
    draft TEXT NOT NULL
  )`;

/** Run `work` in one transaction on a fresh connection, as the other stores do. */
function withDatabase<T>(file: string, work: (db: Database.Database) => T): T {
  let db: Database.Database;
  try {
    db = new Database(file, { timeout: 5_000 });
  } catch (error) {
    throw new DraftStorageError(
      `The drafts database cannot be opened: ${(error as Error).message}`,
    );
  }
  try {
    db.exec(CREATE_TABLE);
    return db.transaction(() => work(db))();
  } catch (error) {
    if (error instanceof Database.SqliteError) {
      throw new DraftStorageError(`The drafts database failed: ${error.message}`);
    }
    throw error;
  } finally {
    db.close();
  }
}

/** The latest draft of one conversation. */
export class TodoDrafts {
  constructor(
    /** The SQLite file shared by all conversations' drafts. */
    private readonly file: string,
    /** Claude Code's session ID of the selected conversation. */
    private readonly conversationId: string,
  ) {}

  /** The active draft, or null when there is none. */
  load(): TodoDraft | null {
    const row = withDatabase(this.file, (db) =>
      db
        .prepare("SELECT draft FROM todo_drafts WHERE conversation_id = ?")
        .get(this.conversationId),
    ) as { draft: string } | undefined;
    if (row === undefined) {
      return null;
    }
    const parsed = todoDraftSchema.safeParse(JSON.parse(row.draft));
    if (!parsed.success) {
      throw new DraftStorageError("The saved draft is not a valid todo draft.");
    }
    return parsed.data;
  }

  /** Replace the active draft. */
  save(draft: TodoDraft): void {
    withDatabase(this.file, (db) => {
      db.prepare(
        `INSERT INTO todo_drafts (conversation_id, draft) VALUES (?, ?)
         ON CONFLICT (conversation_id) DO UPDATE SET draft = excluded.draft`,
      ).run(this.conversationId, JSON.stringify(draft));
    });
  }

  /**
   * Remove the active draft. A new request clears it before generation, so a
   * failed replacement never leaves an older proposal active. A storage failure
   * is printed, not thrown; the context then reports the draft as unavailable.
   */
  tryClear(): void {
    try {
      withDatabase(this.file, (db) => {
        db.prepare("DELETE FROM todo_drafts WHERE conversation_id = ?").run(this.conversationId);
      });
    } catch (error) {
      if (!(error instanceof DraftStorageError)) {
        throw error;
      }
      console.log(`Draft: ${error.message}`);
    }
  }
}
