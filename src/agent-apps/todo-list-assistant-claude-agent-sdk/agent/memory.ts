/**
 * Todos in a local SQLite database, shared by every conversation.
 *
 * Each todo has exactly three fields. The same name and date identify one
 * todo: saving it again updates the estimated duration, and deleting needs only
 * that key. There is no completion or status field.
 */

import Database from "better-sqlite3";

import { InputError, StorageError } from "./errors.js";

export interface TodoItem {
  /** The todo name, as the user wrote it; never blank. */
  readonly project: string;
  /** Estimated duration: an integer number of minutes from 1 to 1440. */
  readonly minutes: number;
  /** Scheduled date in YYYY-MM-DD format. */
  readonly date: string;
}

/** Arguments that cannot form a valid todo; the model can correct them. */
export class TodoInputError extends InputError {
  override name = "TodoInputError";
}

/** The database cannot be opened, read or written; nothing was changed. */
export class TodoStorageError extends StorageError {
  override name = "TodoStorageError";
}

/**
 * The table repeats the rules in SQL, so even a write that bypasses this module
 * cannot store a blank name or a duration outside 1–1440. The composite primary
 * key allows one todo per name and date.
 */
const CREATE_TABLE = `
  CREATE TABLE IF NOT EXISTS todos (
    project TEXT NOT NULL CHECK (length(trim(project)) > 0),
    minutes INTEGER NOT NULL
      CHECK (typeof(minutes) = 'integer' AND minutes BETWEEN 1 AND 1440),
    date TEXT NOT NULL,
    PRIMARY KEY (project, date)
  )`;

/** True for a real calendar date written exactly as YYYY-MM-DD. */
export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  // Date accepts 2026-02-30 and rolls it into March; formatting it back exposes that.
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** Validate the key used by both saving and deletion; return the trimmed name. */
function validateKey(project: string, date: string): string {
  const name = project.trim();
  if (!name) {
    throw new TodoInputError("The todo name must not be blank.");
  }
  if (!isCalendarDate(date)) {
    throw new TodoInputError("The scheduled date must be a valid YYYY-MM-DD date.");
  }
  return name;
}

function validateTodo(project: string, minutes: number, date: string): TodoItem {
  const name = validateKey(project, date);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
    throw new TodoInputError("Estimated duration must be an integer from 1 to 1440 minutes.");
  }
  return { project: name, minutes, date };
}

/**
 * Run `work` on a fresh connection inside one transaction, then close it.
 *
 * Every operation opens its own connection, so nothing is shared between tool
 * calls or kept open between inputs. The first use creates the table. The
 * transaction commits when `work` returns and rolls back when it throws. While
 * another process writes, a connection waits up to `timeout` milliseconds for
 * SQLite's lock instead of failing at once.
 */
function withDatabase<T>(file: string, work: (db: Database.Database) => T): T {
  let db: Database.Database;
  try {
    db = new Database(file, { timeout: 5_000 });
  } catch (error) {
    throw new TodoStorageError(`The todo database cannot be opened: ${(error as Error).message}`);
  }
  try {
    db.exec(CREATE_TABLE);
    // transaction() wraps the function in BEGIN ... COMMIT, or ROLLBACK on an error.
    return db.transaction(() => work(db))();
  } catch (error) {
    if (error instanceof Database.SqliteError) {
      throw new TodoStorageError(`The todo database failed: ${error.message}`);
    }
    throw error;
  } finally {
    db.close();
  }
}

/**
 * Read all todos in the order they were first saved. `rowid` is SQLite's internal
 * row number; an update keeps it, so a changed todo keeps its place.
 */
export function loadTodos(file: string): TodoItem[] {
  const rows = withDatabase(file, (db) =>
    db.prepare("SELECT project, minutes, date FROM todos ORDER BY rowid").all(),
  ) as TodoItem[];
  return rows.map((row) => {
    try {
      return validateTodo(row.project, row.minutes, row.date);
    } catch (error) {
      throw new TodoStorageError(
        `The todo database contains an invalid todo: ${(error as Error).message}`,
      );
    }
  });
}

/** Add a todo, or update the estimated duration of the todo with the same name and date. */
export function saveTodo(file: string, project: string, minutes: number, date: string): TodoItem {
  const todo = validateTodo(project, minutes, date);
  withDatabase(file, (db) =>
    // Values are bound as parameters (?), never pasted into the SQL text.
    db
      .prepare(
        `INSERT INTO todos (project, minutes, date) VALUES (?, ?, ?)
         ON CONFLICT(project, date) DO UPDATE SET minutes = excluded.minutes`,
      )
      .run(todo.project, todo.minutes, todo.date),
  );
  return todo;
}

/** Delete the todo with this name and date. Returns false when none matches. */
export function deleteTodo(file: string, project: string, date: string): boolean {
  const name = validateKey(project, date);
  const { changes } = withDatabase(file, (db) =>
    db.prepare("DELETE FROM todos WHERE project = ? AND date = ?").run(name, date),
  );
  return changes > 0;
}
