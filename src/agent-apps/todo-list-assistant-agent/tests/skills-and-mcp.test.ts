/** Skills progressive disclosure and MCP tools against the local pomodoro server. */

import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { ToolMessage, type BaseMessage } from "@langchain/core/messages";
import { Command } from "@langchain/langgraph";
import { afterEach, describe, expect, it, vi } from "vitest";

import { buildGraph } from "../agent/graph.js";
import { McpConnections, McpServerError } from "../agent/mcp.js";
import { SkillLoadError, loadSkills } from "../agent/skills.js";
import { APP_DIR, SKILLS_DIR, type McpConfig, type McpServerConfig } from "../config/index.js";
import {
  CONFIG,
  ask,
  makeModel,
  systemText,
  tempDir,
  tempSaver,
  tempStore,
  firstInterruptId,
  interruptsOf,
} from "./helpers.js";

vi.spyOn(console, "log").mockImplementation(() => {});

const toolTexts = (messages: BaseMessage[]) =>
  messages.filter((message) => ToolMessage.isInstance(message)).map((message) => message.text);

describe("skills", () => {
  it("loads the shipped skills with their reference files", () => {
    const skills = loadSkills(SKILLS_DIR);
    expect([...skills.keys()]).toEqual(["study-plan", "todo-cleanup"]);
    expect(Object.keys(skills.get("study-plan")!.resources)).toEqual([
      "references/session-guide.md",
    ]);
    expect(loadSkills(path.join(tempDir(), "missing")).size).toBe(0);
  });

  it("rejects malformed skills at startup", () => {
    const write = (name: string, text: string) => {
      const root = tempDir();
      mkdirSync(path.join(root, name));
      writeFileSync(path.join(root, name, "SKILL.md"), text);
      return root;
    };
    expect(() => loadSkills(write("demo", "no frontmatter"))).toThrow(SkillLoadError);
    expect(() => loadSkills(write("demo", "---\nname: other\ndescription: d\n---\nBody"))).toThrow(
      "must match its directory",
    );
    expect(() => loadSkills(write("demo", "---\nname: demo\ndescription: d\n---\n"))).toThrow(
      "no instructions",
    );
    const outside = write("demo", "---\nname: demo\ndescription: d\n---\nBody");
    mkdirSync(path.join(outside, "demo", "references"));
    symlinkSync(
      path.join(SKILLS_DIR, "study-plan", "SKILL.md"),
      path.join(outside, "demo", "references", "x.md"),
    );
    expect(() => loadSkills(outside)).toThrow("outside its skill directory");
  });

  it("discloses instructions only after load_skill runs alone", async () => {
    const skills = loadSkills(SKILLS_DIR);
    const store = tempStore();
    const model = makeModel(
      [
        {
          name: "read_skill_file",
          args: { name: "study-plan", path: "references/session-guide.md" },
        },
      ],
      [{ name: "load_skill", args: { name: "study-plan" }, id: "load" }],
      [
        {
          name: "read_skill_file",
          args: { name: "study-plan", path: "references/session-guide.md" },
        },
      ],
      "Planned.",
    );
    const result = await buildGraph(model, { store, skills, checkpointer: tempSaver() }).invoke(
      ask("Plan my study"),
      CONFIG,
    );
    // Catalog only before loading; full instructions afterward.
    expect(systemText(model, 0)).toContain("- `study-plan`:");
    expect(systemText(model, 0)).not.toContain("# Active skill instructions");
    expect(systemText(model, 2)).toContain("## Skill: study-plan");
    const [early, loaded, guide] = toolTexts(result.messages);
    expect(early).toContain("before reading its files");
    expect(loaded).toContain("Loaded skill study-plan.");
    expect(guide).toContain("# Session count guide");
    expect(result.active_skills).toEqual(["study-plan"]);
  });

  it("rejects a load_skill batch mixed with other calls", async () => {
    const model = makeModel(
      [
        { name: "load_skill", args: { name: "todo-cleanup" }, id: "a" },
        { name: "list_todos", id: "b" },
      ],
      "Ok.",
    );
    const result = await buildGraph(model, {
      store: tempStore(),
      skills: loadSkills(SKILLS_DIR),
    }).invoke(ask());
    expect(toolTexts(result.messages)[0]).toContain("Call load_skill alone");
    expect(result.active_skills).toEqual([]);
  });
});

describe("MCP tools", () => {
  const pomodoro = (overrides: Partial<McpServerConfig> = {}): McpConfig => ({
    servers: {
      pomodoro: {
        transport: "stdio",
        command: "node",
        args: ["--import", "tsx", "mcp-servers/pomodoro.ts"],
        cwd: APP_DIR,
        require_approval: false,
        timeout: 30,
        ...overrides,
      },
    },
  });
  let open: McpConnections[] = [];
  afterEach(async () => {
    await Promise.all(open.map((connections) => connections.close()));
    open = [];
  });

  it("exposes prefixed remote tools and returns their text", async () => {
    const { connections, tools } = await McpConnections.open(pomodoro());
    open.push(connections);
    expect(tools.map((item) => item.name)).toEqual(["pomodoro_plan_pomodoros"]);
    expect(tools[0]!.description).toContain("[MCP server: pomodoro]");

    const model = makeModel(
      [{ name: "pomodoro_plan_pomodoros", args: { minutes: 60 } }],
      [{ name: "pomodoro_plan_pomodoros", args: { minutes: 5000 }, id: "bad" }],
      "Planned.",
    );
    const result = await buildGraph(model, { store: tempStore(), mcpTools: tools }).invoke(ask());
    const [ok, failed] = toolTexts(result.messages);
    expect(ok).toBe(
      "3 focus blocks (25, 25, 10 minutes) with 2 breaks of 5 minutes; 70 minutes including breaks.",
    );
    expect(failed).toBe(
      "The MCP tool reported an error. Details: minutes must be between 1 and 1440.",
    );
  });

  it("pauses for approval unless the server opts out", async () => {
    const { connections, tools } = await McpConnections.open(pomodoro({ require_approval: true }));
    open.push(connections);
    const graph = buildGraph(
      makeModel([{ name: "pomodoro_plan_pomodoros", args: { minutes: 30 } }], "Ok."),
      {
        store: tempStore(),
        mcpTools: tools,
        checkpointer: tempSaver(),
      },
    );
    const paused = await graph.invoke(ask(), CONFIG);
    expect(interruptsOf(paused)[0]!.value).toMatchObject({ tool_name: "pomodoro_plan_pomodoros" });
    const result = await graph.invoke(
      new Command({ resume: { [firstInterruptId(paused)]: { approved: true } } }),
      CONFIG,
    );
    expect(toolTexts(result.messages)[0]).toContain("2 focus blocks");
  });

  it("fails startup for missing tools, name conflicts and unreachable servers", async () => {
    await expect(McpConnections.open(pomodoro({ tools: ["nope"] }))).rejects.toThrow(
      "has no tools named: nope",
    );
    await expect(
      McpConnections.open(pomodoro(), new Set(["pomodoro_plan_pomodoros"])),
    ).rejects.toThrow("conflicts with another tool");
    await expect(
      McpConnections.open({
        servers: {
          web: {
            transport: "streamable_http",
            url: "http://127.0.0.1:9/mcp",
            args: [],
            require_approval: true,
            timeout: 2,
          },
        },
      }),
    ).rejects.toThrow(McpServerError);
  });
});
