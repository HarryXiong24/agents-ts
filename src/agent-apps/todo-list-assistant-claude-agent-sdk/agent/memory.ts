/**
 * Study plans in a local SQLite database, shared by every conversation.
 *
 * Each plan has exactly three fields. The same project and date identify one
 * plan: saving it again updates the minutes, and deleting needs only that key.
 */

import Database from "better-sqlite3";

export interface StudyPlan {
  /** What to study, as the user named it; never blank. */
  readonly project: string;
  /** Planned duration: an integer from 1 to 1440. */
  readonly minutes: number;
  /** Calendar date in YYYY-MM-DD format. */
  readonly date: string;
}

/** Arguments that cannot form a valid plan; the model can correct them. */
export class PlanInputError extends Error {
  override name = "PlanInputError";
}

/** The database cannot be opened, read or written; nothing was changed. */
export class PlanStorageError extends Error {
  override name = "PlanStorageError";
}

/**
 * The table repeats the rules in SQL, so even a write that bypasses this module
 * cannot store a blank project or a minutes value outside 1–1440. The composite
 * primary key allows one plan per project and date.
 */
const CREATE_TABLE = `
  CREATE TABLE IF NOT EXISTS study_plans (
    project TEXT NOT NULL CHECK (length(trim(project)) > 0),
    minutes INTEGER NOT NULL
      CHECK (typeof(minutes) = 'integer' AND minutes BETWEEN 1 AND 1440),
    date TEXT NOT NULL,
    PRIMARY KEY (project, date)
  )`;

/** True for a real calendar date written exactly as YYYY-MM-DD. */
function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  // Date accepts 2026-02-30 and rolls it into March; formatting it back exposes that.
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** Validate the key used by both saving and deletion; return the trimmed project. */
function validateKey(project: string, date: string): string {
  const name = project.trim();
  if (!name) {
    throw new PlanInputError("The project must not be blank.");
  }
  if (!isCalendarDate(date)) {
    throw new PlanInputError("The date must be a valid YYYY-MM-DD date.");
  }
  return name;
}

function validatePlan(project: string, minutes: number, date: string): StudyPlan {
  const name = validateKey(project, date);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
    throw new PlanInputError("Minutes must be an integer from 1 to 1440.");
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
    throw new PlanStorageError(
      `The study plan database cannot be opened: ${(error as Error).message}`,
    );
  }
  try {
    db.exec(CREATE_TABLE);
    // transaction() wraps the function in BEGIN ... COMMIT, or ROLLBACK on an error.
    return db.transaction(() => work(db))();
  } catch (error) {
    if (error instanceof Database.SqliteError) {
      throw new PlanStorageError(`The study plan database failed: ${error.message}`);
    }
    throw error;
  } finally {
    db.close();
  }
}

/**
 * Read all plans in the order they were first saved. `rowid` is SQLite's internal
 * row number; an update keeps it, so a changed plan keeps its place.
 */
export function loadPlans(file: string): StudyPlan[] {
  const rows = withDatabase(file, (db) =>
    db.prepare("SELECT project, minutes, date FROM study_plans ORDER BY rowid").all(),
  ) as StudyPlan[];
  return rows.map((row) => {
    try {
      return validatePlan(row.project, row.minutes, row.date);
    } catch (error) {
      throw new PlanStorageError(
        `The study plan database contains an invalid plan: ${(error as Error).message}`,
      );
    }
  });
}

/** Add a plan, or update the minutes of the plan with the same project and date. */
export function savePlan(file: string, project: string, minutes: number, date: string): StudyPlan {
  const plan = validatePlan(project, minutes, date);
  withDatabase(file, (db) =>
    // Values are bound as parameters (?), never pasted into the SQL text.
    db
      .prepare(
        `INSERT INTO study_plans (project, minutes, date) VALUES (?, ?, ?)
         ON CONFLICT(project, date) DO UPDATE SET minutes = excluded.minutes`,
      )
      .run(plan.project, plan.minutes, plan.date),
  );
  return plan;
}

/** Delete the plan with this project and date. Returns false when none matches. */
export function deletePlan(file: string, project: string, date: string): boolean {
  const name = validateKey(project, date);
  const { changes } = withDatabase(file, (db) =>
    db.prepare("DELETE FROM study_plans WHERE project = ? AND date = ?").run(name, date),
  );
  return changes > 0;
}
