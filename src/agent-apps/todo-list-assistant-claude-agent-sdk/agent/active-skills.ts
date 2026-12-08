/**
 * The most recently loaded skills of each conversation, in their own SQLite file.
 *
 * Python keeps these names in the conversation's checkpointed state and puts
 * the active skills' instructions into every system message. Here Claude Code
 * keeps each loaded skill's instructions in the conversation itself (and adds
 * them again after a summary), so the names only decide which skills'
 * reference files read_skill_file may read. Like the drafts, they survive
 * restarts and summaries.
 */

import Database from "better-sqlite3";

import { MAX_ACTIVE_SKILLS } from "../config/index.js";
import { StorageError } from "./errors.js";

/** The active-skills database cannot be opened, read or written. */
export class ActiveSkillStorageError extends StorageError {
  override name = "ActiveSkillStorageError";
}

const CREATE_TABLE = `
  CREATE TABLE IF NOT EXISTS active_skills (
    conversation_id TEXT PRIMARY KEY,
    names TEXT NOT NULL
  )`;

/** Run `work` in one transaction on a fresh connection, as the other stores do. */
function withDatabase<T>(file: string, work: (db: Database.Database) => T): T {
  let db: Database.Database;
  try {
    db = new Database(file, { timeout: 5_000 });
  } catch (error) {
    throw new ActiveSkillStorageError(
      `The active-skills database cannot be opened: ${(error as Error).message}`,
    );
  }
  try {
    db.exec(CREATE_TABLE);
    return db.transaction(() => work(db))();
  } catch (error) {
    if (error instanceof Database.SqliteError) {
      throw new ActiveSkillStorageError(`The active-skills database failed: ${error.message}`);
    }
    throw error;
  } finally {
    db.close();
  }
}

/** Move a reloaded skill to the end and keep only the most recent ones, as Python's reducer. */
function merged(old: readonly string[], name: string): string[] {
  const names = [...old.filter((item) => item !== name), name];
  return MAX_ACTIVE_SKILLS > 0 ? names.slice(-MAX_ACTIVE_SKILLS) : [];
}

/** The active skills of one conversation. */
export class ActiveSkills {
  constructor(
    /** The SQLite file shared by all conversations. */
    private readonly file: string,
    /** Claude Code's session ID of the selected conversation. */
    private readonly conversationId: string,
  ) {}

  /** Skill names, oldest first. */
  load(): string[] {
    const row = withDatabase(this.file, (db) =>
      db
        .prepare("SELECT names FROM active_skills WHERE conversation_id = ?")
        .get(this.conversationId),
    ) as { names: string } | undefined;
    if (row === undefined) {
      return [];
    }
    const names: unknown = JSON.parse(row.names);
    if (!Array.isArray(names) || !names.every((name) => typeof name === "string")) {
      throw new ActiveSkillStorageError("The saved active skills are not a list of names.");
    }
    return names;
  }

  /** Record a skill Claude Code has just loaded. */
  add(name: string): void {
    withDatabase(this.file, (db) => {
      const row = db
        .prepare("SELECT names FROM active_skills WHERE conversation_id = ?")
        .get(this.conversationId) as { names: string } | undefined;
      const old = row === undefined ? [] : (JSON.parse(row.names) as string[]);
      db.prepare(
        `INSERT INTO active_skills (conversation_id, names) VALUES (?, ?)
         ON CONFLICT (conversation_id) DO UPDATE SET names = excluded.names`,
      ).run(this.conversationId, JSON.stringify(merged(old, name)));
    });
  }
}
