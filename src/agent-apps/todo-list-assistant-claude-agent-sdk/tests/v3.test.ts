/** SQLite storage: the table, transactions, connections, other processes and old JSON. */

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PlanStorageError, deletePlan, loadPlans, savePlan } from "../agent/memory.js";
import { createPlanTools } from "../agent/tools/plans.js";
import { plansDatabase, type AppConfig } from "../config/index.js";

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

const tempDatabase = (): string => path.join(tempDir(), "study_plans.sqlite");

/** Open the database directly, as another program would, and close it afterwards. */
function direct<T>(file: string, work: (db: Database.Database) => T): T {
  const db = new Database(file);
  try {
    return work(db);
  } finally {
    db.close();
  }
}

describe("the study_plans table", () => {
  it("is created on first use with exactly three business fields and a composite key", () => {
    const file = tempDatabase();
    expect(loadPlans(file)).toEqual([]);
    const columns = direct(file, (db) => db.prepare("PRAGMA table_info(study_plans)").all()) as {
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
    loadPlans(file);
    const insert = (project: string, minutes: number) =>
      direct(file, (db) =>
        db.prepare("INSERT INTO study_plans VALUES (?, ?, ?)").run(project, minutes, "2026-10-29"),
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
    const project = `Bob's "SQL"; DROP TABLE study_plans; --`;
    savePlan(file, project, 30, "2026-10-29");
    expect(deletePlan(file, project, "2026-10-29")).toBe(true);
    savePlan(file, project, 45, "2026-10-29");
    expect(loadPlans(file)).toEqual([{ project, minutes: 45, date: "2026-10-29" }]);
  });
});

describe("connections and transactions", () => {
  it("keeps data across restarts and closes every connection", () => {
    const file = tempDatabase();
    savePlan(file, "Python", 60, "2026-10-29");
    // No journal is left behind: each operation committed and closed its connection.
    expect(existsSync(`${file}-journal`)).toBe(false);
    expect(loadPlans(file)).toEqual([{ project: "Python", minutes: 60, date: "2026-10-29" }]);
    expect(deletePlan(file, "Python", "2026-10-29")).toBe(true);
    expect(loadPlans(file)).toEqual([]);
  });

  it("rolls back a failed write and keeps the existing plans", () => {
    const file = tempDatabase();
    savePlan(file, "Python", 60, "2026-10-29");
    // A trigger makes one write fail inside the transaction.
    direct(file, (db) =>
      db.exec(`CREATE TRIGGER refuse BEFORE INSERT ON study_plans WHEN NEW.project = 'Refused'
               BEGIN SELECT RAISE(ABORT, 'refused by test'); END`),
    );
    expect(() => savePlan(file, "Refused", 30, "2026-10-29")).toThrow(PlanStorageError);
    expect(loadPlans(file)).toEqual([{ project: "Python", minutes: 60, date: "2026-10-29" }]);
    savePlan(file, "English", 30, "2026-10-29");
    expect(loadPlans(file)).toHaveLength(2);
  });

  it("reports a file that is not a database and leaves it unchanged", async () => {
    const file = tempDatabase();
    writeFileSync(file, "not a database");
    expect(() => loadPlans(file)).toThrow(PlanStorageError);
    const [save] = createPlanTools(file);
    const result = await save.handler({ project: "Python", minutes: 60, date: "2026-10-29" }, {});
    expect(result.isError).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("not a database");
  });

  it("sees plans written by other processes, including two writing at once", async () => {
    const file = tempDatabase();
    savePlan(file, "Existing", 15, "2026-10-28");
    // Each child process saves 20 plans through this module.
    const script = path.join(path.dirname(file), "writer.mts");
    const memory = pathToFileURL(path.resolve(import.meta.dirname, "../agent/memory.ts")).href;
    writeFileSync(
      script,
      `const { savePlan } = await import(${JSON.stringify(memory)});
       const [file, prefix] = process.argv.slice(2);
       for (let i = 1; i <= 20; i++) savePlan(file, prefix + " " + i, i, "2026-10-29");`,
    );
    const run = (prefix: string) =>
      new Promise<number | null>((resolve) => {
        spawn(process.execPath, ["--import", "tsx", script, file, prefix], {
          cwd: path.resolve(import.meta.dirname, "../../../.."),
          stdio: "inherit",
        }).on("exit", resolve);
      });
    expect(await Promise.all([run("A"), run("B")])).toEqual([0, 0]);
    const plans = loadPlans(file);
    expect(plans).toHaveLength(41);
    expect(plans[0]).toEqual({ project: "Existing", minutes: 15, date: "2026-10-28" });
  }, 30_000);
});

describe("old JSON plans", () => {
  it("are ignored: the database starts empty next to a JSON file", () => {
    const dataDir = tempDir();
    const config = { dataDir } as AppConfig;
    writeFileSync(
      path.join(dataDir, "study_plans.json"),
      '[{"project": "Python", "minutes": 60, "date": "2026-10-29"}]',
    );
    expect(plansDatabase(config)).toBe(path.join(dataDir, "study_plans.sqlite"));
    expect(loadPlans(plansDatabase(config))).toEqual([]);
    writeFileSync(path.join(dataDir, "study_plans.json"), "not json");
    savePlan(plansDatabase(config), "English", 30, "2026-10-29");
    expect(loadPlans(plansDatabase(config))).toEqual([
      { project: "English", minutes: 30, date: "2026-10-29" },
    ]);
  });
});
