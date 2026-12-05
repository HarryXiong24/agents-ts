/**
 * Study plans: save/update/delete rules, the save/delete tools and the per-input
 * context hook. Storage-specific checks for the SQLite database are in v3.test.ts.
 */

import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { HookInput } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import { newConversation } from "../agent/conversations.js";
import { plansContext, plansContextHook } from "../agent/hooks.js";
import { PlanInputError, deletePlan, loadPlans, savePlan } from "../agent/memory.js";
import { buildOptions } from "../agent/runtime.js";
import { createPlanTools } from "../agent/tools/plans.js";
import { createToolServer } from "../agent/tools/index.js";
import { plansDatabase, type AppConfig } from "../config/index.js";

const log = vi.spyOn(console, "log").mockImplementation(() => {});
const cleanups: (() => unknown)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    cleanup();
  }
  log.mockClear();
});

/** A database path in a fresh temporary directory; the file does not exist yet. */
function tempFile(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "claude-plans-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "study_plans.sqlite");
}

/** The text of a tool result's first content block. */
function firstText(result: { content: { type: string }[] }): string {
  const block = result.content[0];
  return block && "text" in block && typeof block.text === "string" ? block.text : "";
}

describe("plan storage", () => {
  it("starts empty, adds plans and updates the same project and date", () => {
    const file = tempFile();
    expect(loadPlans(file)).toEqual([]);
    savePlan(file, " Python ", 60, "2026-10-29");
    savePlan(file, "English", 30, "2026-10-29");
    savePlan(file, "Python", 45, "2026-10-30");
    savePlan(file, "Python", 90, "2026-10-29");
    // Exactly three fields per plan; the update changed only the matching key.
    expect(loadPlans(file)).toEqual([
      { project: "Python", minutes: 90, date: "2026-10-29" },
      { project: "English", minutes: 30, date: "2026-10-29" },
      { project: "Python", minutes: 45, date: "2026-10-30" },
    ]);
  });

  it("deletes only the matching plan and reports a miss", () => {
    const file = tempFile();
    expect(deletePlan(file, "Python", "2026-10-29")).toBe(false);

    savePlan(file, "Python", 60, "2026-10-29");
    savePlan(file, "English", 30, "2026-10-29");
    expect(deletePlan(file, "Python", "2026-10-29")).toBe(true);
    expect(deletePlan(file, "Python", "2026-10-29")).toBe(false);
    expect(loadPlans(file)).toEqual([{ project: "English", minutes: 30, date: "2026-10-29" }]);
    expect(deletePlan(file, "English", "2026-10-29")).toBe(true);
    expect(loadPlans(file)).toEqual([]);
  });

  it("rejects invalid plans before opening the database", () => {
    const file = tempFile();
    expect(() => savePlan(file, "  ", 60, "2026-10-29")).toThrow(PlanInputError);
    for (const minutes of [0, 1441, 1.5]) {
      expect(() => savePlan(file, "Python", minutes, "2026-10-29")).toThrow(PlanInputError);
    }
    for (const date of ["2026-02-30", "2026-1-5", "tomorrow"]) {
      expect(() => savePlan(file, "Python", 60, date)).toThrow(PlanInputError);
      expect(() => deletePlan(file, "Python", date)).toThrow(PlanInputError);
    }
    expect(existsSync(file)).toBe(false);
  });
});

describe("plan tools", () => {
  it("confirm a save with the full list and print the tool line", async () => {
    const file = tempFile();
    const [save] = createPlanTools(file);
    const result = await save.handler({ project: "Python", minutes: 60, date: "2026-10-29" }, {});
    expect(result.isError).toBeUndefined();
    const text = firstText(result);
    expect(text).toContain("Saved study plan: Python, 60 minutes, on 2026-10-29.");
    expect(text).toContain("# Current study plans");
    expect(text).toContain('"minutes": 60');
    expect(log).toHaveBeenCalledWith("Tool: Saved study plan: Python, 60 minutes, on 2026-10-29.");
  });

  it("report a missing plan and return input errors as failed results", async () => {
    const file = tempFile();
    const [save, remove] = createPlanTools(file);
    const missing = await remove.handler({ project: "Python", date: "2026-10-29" }, {});
    expect(firstText(missing)).toContain(
      "Study plan not found: Python, 2026-10-29. No plans were deleted.",
    );
    const invalid = await save.handler({ project: "Python", minutes: 0, date: "2026-10-29" }, {});
    expect(invalid).toEqual({
      content: [{ type: "text", text: "Minutes must be an integer from 1 to 1440." }],
      isError: true,
    });
    expect(loadPlans(file)).toEqual([]);
  });
});

describe("saved plans in the model context", () => {
  it("adds the plans read just then to each input", async () => {
    const file = tempFile();
    savePlan(file, "Python", 60, "2026-10-29");
    const hook = plansContextHook(file).hooks[0]!;
    const input = {
      hook_event_name: "UserPromptSubmit",
      prompt: "What plans do I have?",
      session_id: "s",
      transcript_path: "",
      cwd: "",
    } as HookInput;
    const output = await hook(input, undefined, { signal: new AbortController().signal });
    expect(output).toMatchObject({ hookSpecificOutput: { hookEventName: "UserPromptSubmit" } });
    expect(JSON.stringify(output)).toContain("Python");

    // A later change is visible to the next input without restarting.
    deletePlan(file, "Python", "2026-10-29");
    expect(plansContext(file)).toContain("[]");
  });

  it("explains an unreadable database instead of failing the input", () => {
    const file = tempFile();
    writeFileSync(file, "not a database");
    expect(plansContext(file)).toContain("Saved study plans are unavailable");
  });

  it("is registered as a UserPromptSubmit hook with the plan tools allowed", () => {
    const config: AppConfig = {
      dataDir: path.dirname(tempFile()),
      model: {
        apiKey: "gsk-test-not-real",
        model: "openai/gpt-oss-20b",
        baseUrl: "http://127.0.0.1:9",
        temperature: 0,
        timeoutMs: 5_000,
        maxRetries: 1,
      },
    };
    const options = buildOptions(
      config,
      { url: "http://127.0.0.1:1", token: "t", close: async () => {} },
      createToolServer(plansDatabase(config)),
      newConversation("plans"),
    );
    expect(Object.keys(options.hooks ?? {})).toEqual(["UserPromptSubmit"]);
    expect(options.allowedTools).toContain("mcp__todo__save_study_plan");
    expect(options.allowedTools).toContain("mcp__todo__delete_study_plan");
  });
});
