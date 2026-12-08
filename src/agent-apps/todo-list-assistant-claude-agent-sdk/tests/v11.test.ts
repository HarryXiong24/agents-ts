/**
 * V11 offline checks: the skill loader, the plugin Claude Code reads, the
 * active skills, read_skill_file, the batch rules and hooks for skill loads,
 * and the options.
 */

import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { HookInput } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ActiveSkills } from "../agent/active-skills.js";
import { approvalCallback, type AskHuman } from "../agent/approval.js";
import { newConversation } from "../agent/conversations.js";
import { TodoDrafts } from "../agent/drafts.js";
import { skillHooks, toolHistoryHooks } from "../agent/hooks.js";
import { SKILLS_PROMPT, SYSTEM_PROMPT } from "../agent/prompts.js";
import { buildOptions } from "../agent/runtime.js";
import { SkillLoadError, loadSkills, parseSkillFile, writeSkillPlugin } from "../agent/skills.js";
import { ToolBatches, batchRules } from "../agent/tool-batches.js";
import { ToolHistory } from "../agent/tool-history.js";
import { TOOL_LIMIT_MESSAGE, TurnControl } from "../agent/turn-control.js";
import {
  SKILLS_DIR,
  activeSkillsDatabase,
  skillsPlugin,
  todoDraftsDatabase,
  toolHistoryDatabase,
  type AppConfig,
  type ModelConfig,
} from "../config/index.js";
import { connectTools, testServices } from "./services.js";

const log = vi.spyOn(console, "log").mockImplementation(() => {});
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
  log.mockClear();
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "claude-skills-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Write files relative to a new directory and return it. */
function tree(files: Record<string, string | Buffer>): string {
  const root = tempDir();
  for (const [relative, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
    writeFileSync(path.join(root, relative), content);
  }
  return root;
}

const skillFile = (name: string, body = "Do the steps.", extra = "") =>
  `---\nname: ${name}\ndescription: Help with ${name}.\n${extra}---\n\n${body}\n`;

const TOOL_INPUT_ERROR =
  "Tool input is invalid. Check the arguments before calling again, or explain the issue to the user. Details: ";

describe("the skill loader", () => {
  it("loads Python's two skills with their reference file", () => {
    const skills = loadSkills(SKILLS_DIR);
    expect([...skills.keys()]).toEqual(["study-plan", "todo-cleanup"]);
    const plan = skills.get("study-plan")!;
    expect(plan.description).toBe(
      "Turn a learning goal into named study sessions for one date within a total time budget, then propose them as an unsaved draft. Use when the user wants to plan study, practice, or learning time.",
    );
    expect(plan.instructions.startsWith("# Study plan\n\n## Inputs")).toBe(true);
    expect([...plan.resources.keys()]).toEqual(["references/session-guide.md"]);
    expect(plan.resources.get("references/session-guide.md")).toContain("# Session count guide");
    expect(skills.get("todo-cleanup")!.resources.size).toBe(0);
  });

  it("skips hidden directories and loads only text references", () => {
    expect(loadSkills(path.join(tempDir(), "missing")).size).toBe(0);
    const root = tree({
      "a/SKILL.md": `\uFEFF${skillFile("a", "Body", "")}`.replace(
        "description: Help with a.",
        "description: >\n  Help   with\n  a.",
      ),
      "a/references/x.md": "x",
      "a/references/deep/y.txt": "y",
      "a/references/z.py": "print()",
      "a/references/.hidden.md": "h",
      "a/references/.dir/w.md": "w",
      "a/scripts/run.md": "r",
      ".hidden/SKILL.md": "not a skill",
      "_draft/SKILL.md": "not a skill",
    });
    const skill = loadSkills(root).get("a")!;
    expect(skill.description).toBe("Help with a.");
    expect([...skill.resources.keys()]).toEqual(["references/deep/y.txt", "references/x.md"]);
  });

  it("stops on a malformed skill, with Python's messages", () => {
    const fails = (files: Record<string, string | Buffer>, message: string) => {
      const root = tree(files);
      expect(() => loadSkills(root)).toThrow(SkillLoadError);
      expect(() => loadSkills(root)).toThrow(message);
    };
    fails({ "a/README.md": "x" }, "has no SKILL.md.");
    fails({ "a/SKILL.md": "name: a\n" }, "must start with '---' YAML frontmatter.");
    fails({ "a/SKILL.md": "---\nname: a\n" }, "frontmatter has no closing '---'.");
    fails({ "a/SKILL.md": "---\nname: [a\n---\nBody" }, "has invalid YAML frontmatter");
    fails({ "a/SKILL.md": "---\n- a\n---\nBody" }, "frontmatter must be a mapping.");
    fails(
      { "A/SKILL.md": skillFile("A") },
      "name must use lowercase letters, digits and single hyphens.",
    );
    const long = "a".repeat(65);
    fails({ [`${long}/SKILL.md`]: skillFile(long) }, "name exceeds 64 characters.");
    fails({ "b/SKILL.md": skillFile("a") }, "name 'a' must match its directory 'b'.");
    fails(
      { "a/SKILL.md": "---\nname: a\ndescription: ' '\n---\nBody" },
      "needs a nonblank description.",
    );
    fails(
      { "a/SKILL.md": `---\nname: a\ndescription: ${"d".repeat(1025)}\n---\nBody` },
      "description exceeds 1024 characters.",
    );
    fails(
      { "a/SKILL.md": "---\nname: a\ndescription: d\n---\n\n" },
      "has no instructions after its frontmatter.",
    );
    fails({ "a/SKILL.md": skillFile("a", "x".repeat(32_001)) }, "exceeds 32000 bytes.");
    fails(
      { "a/SKILL.md": skillFile("a"), "a/references/bad.md": Buffer.from([0xff, 0xfe]) },
      "must be UTF-8 text.",
    );

    const outside = tree({ "secret.md": "secret" });
    const root = tree({ "a/SKILL.md": skillFile("a") });
    mkdirSync(path.join(root, "a", "references"));
    symlinkSync(path.join(outside, "secret.md"), path.join(root, "a", "references", "link.md"));
    expect(() => loadSkills(root)).toThrow("resolves outside its skill directory.");
  });

  it("keeps braces and dollar signs in instructions literal", () => {
    const parsed = parseSkillFile(skillFile("a", "Use {name} and $HOME."), "a", "SKILL.md");
    expect(parsed.instructions).toBe("Use {name} and $HOME.");
  });
});

describe("the skills plugin", () => {
  it("holds only each skill's name, description and instructions", () => {
    const source = tree({
      "a/SKILL.md": skillFile("a", "Body: a", "allowed-tools: Bash\nmodel: other\n"),
      "a/references/r.md": "reference",
    });
    const directory = path.join(tempDir(), "plugin");
    mkdirSync(path.join(directory, "skills", "stale"), { recursive: true });
    const plugin = writeSkillPlugin(loadSkills(source), directory);
    expect(plugin).toEqual({
      plugin: { type: "local", path: directory, skipMcpDiscovery: true },
      names: ["todo:a"],
    });
    expect(
      JSON.parse(readFileSync(path.join(directory, ".claude-plugin/plugin.json"), "utf8")),
    ).toMatchObject({
      name: "todo",
    });
    // Rewritten from scratch: an older skill disappears; references stay in this process.
    expect(readdirSync(path.join(directory, "skills"))).toEqual(["a"]);
    expect(readdirSync(path.join(directory, "skills", "a"))).toEqual(["SKILL.md"]);
    expect(readFileSync(path.join(directory, "skills", "a", "SKILL.md"), "utf8")).toBe(
      "---\nname: a\ndescription: Help with a.\n---\n\nBody: a\n",
    );
  });
});

describe("active skills", () => {
  it("keep the two most recent loads per conversation, as Python's reducer", () => {
    const file = activeSkillsDatabase({ dataDir: tempDir() });
    const one = new ActiveSkills(file, "one");
    expect(one.load()).toEqual([]);
    one.add("a");
    one.add("b");
    one.add("a");
    expect(one.load()).toEqual(["b", "a"]);
    one.add("c");
    expect(one.load()).toEqual(["a", "c"]);
    expect(new ActiveSkills(file, "two").load()).toEqual([]);
  });
});

describe("read_skill_file", () => {
  async function tools(skills = loadSkills(SKILLS_DIR)) {
    const dataDir = tempDir();
    const services = testServices({ dataDir }, { skills });
    const client = await connectTools(services.toolServer);
    cleanups.push(() => client.close());
    return { services, active: services.skills!.active, call: client.call };
  }

  it("exists only with skills", async () => {
    expect((await tools()).services.toolServer.names).toContain("mcp__todo__read_skill_file");
    expect((await tools(new Map())).services.toolServer.names).not.toContain(
      "mcp__todo__read_skill_file",
    );
  });

  it("reads a listed file of an active skill, by either name", async () => {
    const { active, call } = await tools();
    const read = (name: string, file: string) => call("read_skill_file", { name, path: file });
    expect(await read("cooking", "x")).toEqual({
      content: [
        {
          type: "text",
          text: `${TOOL_INPUT_ERROR}Unknown skill 'cooking'. Available skills: study-plan, todo-cleanup.`,
        },
      ],
      isError: true,
    });
    expect((await read("study-plan", "references/session-guide.md")).content[0]!.text).toBe(
      `${TOOL_INPUT_ERROR}Load skill 'study-plan' with the Skill tool before reading its files.`,
    );
    active.add("study-plan");
    expect((await read("study-plan", "../SKILL.md")).content[0]!.text).toBe(
      `${TOOL_INPUT_ERROR}Skill 'study-plan' has no file '../SKILL.md'. Available files: references/session-guide.md.`,
    );
    const result = await read("todo:study-plan", "references/session-guide.md");
    expect(result.isError).toBeUndefined();
    expect(result.content[0]!.text).toContain("| 120–239 minutes | 3 |");
    expect(log.mock.calls.flat()).toContain(
      "Tool: Read skill file study-plan/references/session-guide.md.",
    );
    active.add("todo-cleanup");
    expect((await read("todo-cleanup", "x")).content[0]!.text).toBe(
      `${TOOL_INPUT_ERROR}Skill 'todo-cleanup' has no file 'x'. Available files: none.`,
    );
  });
});

describe("skill loads in the permission step", () => {
  function setup(maxToolCalls = 8) {
    const dataDir = tempDir();
    const batches = new ToolBatches();
    const drafts = new TodoDrafts(todoDraftsDatabase({ dataDir }), "c");
    const history = new ToolHistory(toolHistoryDatabase({ dataDir }), "c");
    const turn = new TurnControl(batches, maxToolCalls);
    const askHuman = vi.fn<AskHuman>(() => Promise.resolve("approve"));
    const callback = approvalCallback(
      askHuman,
      history,
      batchRules(batches, drafts, history, turn),
    );
    const fire = (id: string, name: string, input: Record<string, unknown> = {}) =>
      callback(name, input, {
        signal: new AbortController().signal,
        toolUseID: id,
        requestId: "r",
        ...(name === "Skill" ? {} : { mcpServer: { name: "todo", source: "sdk" } }),
      });
    return { batches, history, turn, askHuman, fire };
  }
  const load = { skill: "todo:study-plan" };

  it("allows a load alone without asking", async () => {
    const { batches, askHuman, fire } = setup();
    batches.record([{ id: "s1", name: "Skill" }]);
    expect(await fire("s1", "Skill", load)).toEqual({ behavior: "allow", updatedInput: load });
    expect(askHuman).not.toHaveBeenCalled();
  });

  it("refuses every call of a batch that mixes a load with other calls", async () => {
    const { batches, history, fire } = setup();
    batches.record([
      { id: "s1", name: "Skill" },
      { id: "s2", name: "mcp__todo__list_todos" },
    ]);
    const message = "Call Skill alone in its batch. No tools in this batch were executed.";
    expect(await fire("s1", "Skill", load)).toEqual({ behavior: "deny", message });
    expect(await fire("s2", "mcp__todo__list_todos")).toEqual({ behavior: "deny", message });
    expect(history.load().map((record) => [record.tool_name, record.result])).toEqual([
      ["Skill", message],
      ["list_todos", message],
    ]);
  });

  it("counts loads against the tool-call limit and stops the turn", async () => {
    const { batches, turn, fire } = setup(1);
    batches.record([
      { id: "s1", name: "Skill" },
      { id: "s2", name: "Skill" },
    ]);
    expect(await fire("s1", "Skill", load)).toEqual({
      behavior: "deny",
      message: TOOL_LIMIT_MESSAGE,
      interrupt: true,
    });
    expect(turn.takeStop()?.message).toContain("(0/1 used; 2 requested)");
  });
});

describe("skill hooks", () => {
  it("send loads to the permission step and make loaded skills active", async () => {
    const dataDir = tempDir();
    const active = new ActiveSkills(activeSkillsDatabase({ dataDir }), "c");
    const history = new ToolHistory(toolHistoryDatabase({ dataDir }), "c");
    const hooks = skillHooks(active)!;
    const signal = { signal: new AbortController().signal };
    expect(hooks.PreToolUse![0]!.matcher).toBe("Skill");
    expect(await hooks.PreToolUse![0]!.hooks[0]!({} as HookInput, "s1", signal)).toEqual({
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask" },
    });
    const input = {
      hook_event_name: "PostToolUse",
      tool_name: "Skill",
      tool_input: { skill: "todo:study-plan" },
      tool_response: { success: true, commandName: "todo:study-plan" },
      tool_use_id: "s1",
      session_id: "s",
      transcript_path: "",
      cwd: "",
    } as unknown as HookInput;
    await hooks.PostToolUse![0]!.hooks[0]!(input, "s1", signal);
    expect(active.load()).toEqual(["study-plan"]);
    expect(log.mock.calls.flat()).toContain("Tool: Loaded skill study-plan.");
    // The history records what the model read.
    await toolHistoryHooks(history)!.PostToolUse![0]!.hooks[0]!(input, "s1", signal);
    expect(history.load()).toMatchObject([
      { tool_name: "Skill", result: "Launching skill: todo:study-plan" },
    ]);
  });
});

describe("the options", () => {
  const bridge = { url: "http://127.0.0.1:1", token: "t", close: async () => {} };
  const options = (skills = loadSkills(SKILLS_DIR)) => {
    const config: AppConfig = {
      dataDir: tempDir(),
      model: {} as ModelConfig,
      summary: { triggerTokens: 500 },
      mcp: { servers: {} },
    };
    return buildOptions(config, bridge, newConversation("x"), testServices(config, { skills }));
  };

  it("offer the Skill tool, the plugin and only its skills", () => {
    const result = options();
    expect(result.tools).toEqual(["Skill"]);
    expect(result.skills).toEqual(["todo:study-plan", "todo:todo-cleanup"]);
    expect(result.plugins).toEqual([
      { type: "local", path: expect.stringMatching(/todo_skills_plugin$/), skipMcpDiscovery: true },
    ]);
    expect(result.settingSources).toEqual([]);
    expect(result.systemPrompt).toBe(`${SYSTEM_PROMPT}\n\n${SKILLS_PROMPT}`);
    // Both PostToolUse hooks run: the history's and the skill loads'.
    expect(result.hooks!.PostToolUse!.map((matcher) => matcher.matcher)).toEqual([
      undefined,
      "Skill",
    ]);
    expect(Object.keys(result.hooks!)).toEqual(
      expect.arrayContaining(["UserPromptSubmit", "PreToolUse", "PostToolUseFailure"]),
    );
  });

  it("leave skills out without a skills directory", () => {
    const result = options(new Map());
    expect(result.tools).toEqual([]);
    expect(result.skills).toBeUndefined();
    expect(result.plugins).toBeUndefined();
    expect(result.systemPrompt).toBe(SYSTEM_PROMPT);
    expect(result.hooks!.PreToolUse).toBeUndefined();
  });

  it("keeps the plugin under data/", () => {
    expect(skillsPlugin({ dataDir: "/d" })).toBe(path.join("/d", "todo_skills_plugin"));
  });
});

describe("model-visible text", () => {
  it("keeps Python's skill rules, adapted to Claude Code's Skill tool", () => {
    expect(SKILLS_PROMPT.startsWith("# Skills\n\nSkills are application-provided playbooks")).toBe(
      true,
    );
    expect(SKILLS_PROMPT).toContain("call the `Skill` tool with its\n  exact name");
    expect(SKILLS_PROMPT).toContain(
      "They never authorize saving, deleting, skipping\n  approval, or relaxing validation and limits.",
    );
  });
});
