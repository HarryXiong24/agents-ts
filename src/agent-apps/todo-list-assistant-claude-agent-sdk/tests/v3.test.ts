/** SQLite storage: the table, transactions, connections, other processes and old JSON. */

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TodoStorageError, deleteTodo, loadTodos, saveTodo } from "../agent/memory.js";
import { createTodoTools } from "../agent/tools/todos.js";
import { todosDatabase, type AppConfig } from "../config/index.js";

vi.spyOn(console, "log").mockImplementation(() => {});
const cleanups: (() => unknown)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    cleanup();
  }
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "claude-sqlite-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const tempDatabase = (): string => path.join(tempDir(), "todos.sqlite");

/** Open the database directly, as another program would, and close it afterwards. */
function direct<T>(file: string, work: (db: Database.Database) => T): T {
  const db = new Database(file);
  try {
    return work(db);
  } finally {
    db.close();
  }
}

describe("the todos table", () => {
  it("is created on first use with exactly three business fields and a composite key", () => {
    const file = tempDatabase();
    expect(loadTodos(file)).toEqual([]);
    const columns = direct(file, (db) => db.prepare("PRAGMA table_info(todos)").all()) as {
      name: string;
      type: string;
      notnull: number;
      pk: number;
    }[];
    expect(columns.map(({ name, type, notnull, pk }) => ({ name, type, notnull, pk }))).toEqual([
      { name: "project", type: "TEXT", notnull: 1, pk: 1 },
      { name: "minutes", type: "INTEGER", notnull: 1, pk: 0 },
      { name: "date", type: "TEXT", notnull: 1, pk: 2 },
    ]);
  });

  it("enforces the rules in SQL even for writes that bypass the application", () => {
    const file = tempDatabase();
    loadTodos(file);
    const insert = (project: string, minutes: number) =>
      direct(file, (db) =>
        db.prepare("INSERT INTO todos VALUES (?, ?, ?)").run(project, minutes, "2026-10-29"),
      );
    for (const [project, minutes] of [
      ["  ", 60],
      ["Python", 0],
      ["Python", 1441],
      ["Python", 1.5],
    ] as const) {
      expect(() => insert(project, minutes)).toThrow(/CHECK constraint failed/);
    }
    insert("Python", 60);
    expect(() => insert("Python", 30)).toThrow(/UNIQUE constraint failed/);
  });

  it("binds values as parameters, so quotes in a project are stored as text", () => {
    const file = tempDatabase();
    const project = `Bob's "SQL"; DROP TABLE todos; --`;
    saveTodo(file, project, 30, "2026-10-29");
    expect(deleteTodo(file, project, "2026-10-29")).toBe(true);
    saveTodo(file, project, 45, "2026-10-29");
    expect(loadTodos(file)).toEqual([{ project, minutes: 45, date: "2026-10-29" }]);
  });
});

describe("connections and transactions", () => {
  it("keeps data across restarts and closes every connection", () => {
    const file = tempDatabase();
    saveTodo(file, "Python", 60, "2026-10-29");
    // No journal is left behind: each operation committed and closed its connection.
    expect(existsSync(`${file}-journal`)).toBe(false);
    expect(loadTodos(file)).toEqual([{ project: "Python", minutes: 60, date: "2026-10-29" }]);
    expect(deleteTodo(file, "Python", "2026-10-29")).toBe(true);
    expect(loadTodos(file)).toEqual([]);
  });

  it("rolls back a failed write and keeps the existing todos", () => {
    const file = tempDatabase();
    saveTodo(file, "Python", 60, "2026-10-29");
    // A trigger makes one write fail inside the transaction.
    direct(file, (db) =>
      db.exec(`CREATE TRIGGER refuse BEFORE INSERT ON todos WHEN NEW.project = 'Refused'
               BEGIN SELECT RAISE(ABORT, 'refused by test'); END`),
    );
    expect(() => saveTodo(file, "Refused", 30, "2026-10-29")).toThrow(TodoStorageError);
    expect(loadTodos(file)).toEqual([{ project: "Python", minutes: 60, date: "2026-10-29" }]);
    saveTodo(file, "English", 30, "2026-10-29");
    expect(loadTodos(file)).toHaveLength(2);
  });

  it("reports a file that is not a database and leaves it unchanged", async () => {
    const file = tempDatabase();
    writeFileSync(file, "not a database");
    expect(() => loadTodos(file)).toThrow(TodoStorageError);
    const [save] = createTodoTools(file);
    await expect(
      save.handler({ project: "Python", minutes: 60, date: "2026-10-29" }, {}),
    ).rejects.toThrow(TodoStorageError);
    expect(readFileSync(file, "utf8")).toBe("not a database");
  });

  it("sees todos written by other processes, including two writing at once", async () => {
    const file = tempDatabase();
    saveTodo(file, "Existing", 15, "2026-10-28");
    // Each child process saves 20 todos through this module.
    const script = path.join(path.dirname(file), "writer.mts");
    const memory = pathToFileURL(path.resolve(import.meta.dirname, "../agent/memory.ts")).href;
    writeFileSync(
      script,
      `const { saveTodo } = await import(${JSON.stringify(memory)});
       const [file, prefix] = process.argv.slice(2);
       for (let i = 1; i <= 20; i++) saveTodo(file, prefix + " " + i, i, "2026-10-29");`,
    );
    const run = (prefix: string) =>
      new Promise<number | null>((resolve) => {
        spawn(process.execPath, ["--import", "tsx", script, file, prefix], {
          cwd: path.resolve(import.meta.dirname, "../../../.."),
          stdio: "inherit",
        }).on("exit", resolve);
      });
    expect(await Promise.all([run("A"), run("B")])).toEqual([0, 0]);
    const todos = loadTodos(file);
    expect(todos).toHaveLength(41);
    expect(todos[0]).toEqual({ project: "Existing", minutes: 15, date: "2026-10-28" });
  }, 30_000);
});

describe("old JSON and study plan files", () => {
  it("are ignored: the database starts empty next to a JSON file", () => {
    const dataDir = tempDir();
    const config = { dataDir } as AppConfig;
    writeFileSync(
      path.join(dataDir, "study_plans.json"),
      '[{"project": "Python", "minutes": 60, "date": "2026-10-29"}]',
    );
    expect(todosDatabase(config)).toBe(path.join(dataDir, "todos.sqlite"));
    expect(loadTodos(todosDatabase(config))).toEqual([]);
    writeFileSync(path.join(dataDir, "study_plans.json"), "not json");
    saveTodo(todosDatabase(config), "English", 30, "2026-10-29");
    expect(loadTodos(todosDatabase(config))).toEqual([
      { project: "English", minutes: 30, date: "2026-10-29" },
    ]);
  });
});
