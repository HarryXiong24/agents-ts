/** Validate todos and persist them in a local SQLite database. */

import { mkdirSync } from "node:fs";
import path from "node:path";

import Database from "better-sqlite3";

import { DATA_DIR } from "../config/index.js";
import { InputTypeError, InputValueError } from "./errors.js";
import { isCalendarDate } from "./schemas.js";

/** Resolve data files from application configuration, independent of this module. */
export const DATABASE_FILE = path.join(DATA_DIR, "todos.sqlite");

/** A todo has a name, an estimated duration, and a scheduled date. */
export interface TodoItem {
  project: string;
  minutes: number;
  date: string;
}

/** Project and date identify a todo; reads and writes share this validation. */
export function validateTodoKey(project: unknown, scheduledDate: unknown): [string, string] {
  if (typeof project !== "string") {
    throw new InputTypeError("The todo name must be a string.");
  }
  const name = project.trim();
  if (!name) {
    throw new InputValueError("The todo name must not be empty.");
  }
  if (typeof scheduledDate !== "string") {
    throw new InputTypeError("The scheduled date must be a string.");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(scheduledDate)) {
    throw new InputValueError("The scheduled date must use YYYY-MM-DD format.");
  }
  if (!isCalendarDate(scheduledDate)) {
    throw new InputValueError("The scheduled date must be a valid date in YYYY-MM-DD format.");
  }
  return [name, scheduledDate];
}

/** Use TypeError for invalid types and Error for invalid values. */
export function validateTodo(project: unknown, minutes: unknown, scheduledDate: unknown): TodoItem {
  const [name, date] = validateTodoKey(project, scheduledDate);
  if (typeof minutes !== "number" || !Number.isInteger(minutes)) {
    throw new InputTypeError("Estimated duration must be an integer number of minutes.");
  }
  if (minutes < 1 || minutes > 1440) {
    throw new InputValueError("Estimated duration must be between 1 and 1440 minutes.");
  }
  return { project: name, minutes, date };
}

/**
 * Todo persistence for one SQLite file. The graph receives one store at startup;
 * tests pass a store backed by a temporary file.
 */
export class TodoStore {
  constructor(readonly file: string = DATABASE_FILE) {}

  /** Return all todos in insertion order, or an empty list if there are none. */
  loadTodos(): TodoItem[] {
    return this.connect((db) => {
      const rows = db
        .prepare("SELECT project, minutes, date FROM todos ORDER BY rowid")
        .all() as TodoItem[];
      // Stored rows pass the same validation as new input before entering prompts.
      return rows.map((row) => validateTodo(row.project, row.minutes, row.date));
    });
  }

  /** Insert a todo or update its duration when project and date already exist. */
  saveTodo(project: unknown, minutes: unknown, scheduledDate: unknown): TodoItem {
    const todo = validateTodo(project, minutes, scheduledDate);
    this.connect((db) => {
      // Bind values with ? parameters, including project names containing quotes.
      // Update only duration on a key conflict, preserving insertion order.
      db.prepare(
        `INSERT INTO todos (project, minutes, date) VALUES (?, ?, ?)
         ON CONFLICT(project, date) DO UPDATE SET minutes = excluded.minutes`,
      ).run(todo.project, todo.minutes, todo.date);
    });
    // Return only after the write commits so tools can report success.
    return todo;
  }

  /** Delete by project and date; return true if deleted, otherwise false. */
  deleteTodo(project: unknown, scheduledDate: unknown): boolean {
    const [name, date] = validateTodoKey(project, scheduledDate);
    return this.connect(
      (db) =>
        db.prepare("DELETE FROM todos WHERE project = ? AND date = ?").run(name, date).changes > 0,
    );
  }

  /** Open a connection, prepare the table, run one transaction, then close. */
  private connect<T>(work: (db: Database.Database) => T): T {
    mkdirSync(path.dirname(this.file), { recursive: true });
    // Each call opens its own connection; SQLite waits up to 10 seconds for writes.
    const db = new Database(this.file, { timeout: 10_000 });
    try {
      db.exec(
        `CREATE TABLE IF NOT EXISTS todos (
          project TEXT NOT NULL CHECK (length(trim(project)) > 0),
          minutes INTEGER NOT NULL
            CHECK (typeof(minutes) = 'integer' AND minutes BETWEEN 1 AND 1440),
          date TEXT NOT NULL,
          PRIMARY KEY (project, date)
        )`,
      );
      // transaction() commits on return and rolls back when work throws.
      return db.transaction(() => work(db))();
    } finally {
      db.close();
    }
  }
}
