/** Load skill instructions into State and read their bundled reference files. */

import { ToolMessage } from "@langchain/core/messages";
import { tool, type ToolRuntime } from "@langchain/core/tools";
import { Command } from "@langchain/langgraph";
import { z } from "zod";

import { InputValueError } from "../errors.js";
import type { Skill, SkillRegistry } from "../skills.js";
import type { AgentStateValue } from "../state.js";

/** Bind the startup skill registry; State records which skills are active. */
export function createSkillTools(skills: SkillRegistry) {
  const registry = new Map(skills);

  function find(name: string): Skill {
    const skill = registry.get(name);
    if (skill === undefined) {
      const available = [...registry.keys()].sort().join(", ");
      throw new InputValueError(
        `Unknown skill ${JSON.stringify(name)}. Available skills: ${available}.`,
      );
    }
    return skill;
  }

  const loadSkill = tool(
    ({ name }, runtime: ToolRuntime<AgentStateValue>) => {
      const skill = find(name);
      console.log(`Tool: Loaded skill ${skill.name}.`);
      let content =
        `Loaded skill ${skill.name}. Its instructions are now in the system ` +
        "context under Active skill instructions.";
      const files = Object.keys(skill.resources);
      if (files.length > 0) {
        content += ` Files: ${files.join(", ")}.`;
      }
      // Command records the name in State and answers this exact tool request.
      return new Command({
        update: {
          active_skills: [skill.name],
          messages: [
            new ToolMessage({ content, tool_call_id: runtime.toolCallId, name: "load_skill" }),
          ],
        },
      });
    },
    {
      name: "load_skill",
      description: `Load one listed skill's full instructions into this conversation.

name must exactly match a skill listed under Skills in the system context.
Call this alone, before following that skill. Its instructions are added
to the system context of later steps. This never saves or changes todos.`,
      schema: z.object({ name: z.string() }),
    },
  );

  const readSkillFile = tool(
    ({ name, path }, runtime: ToolRuntime<AgentStateValue>) => {
      const skill = find(name);
      if (!(runtime.state?.active_skills ?? []).includes(name)) {
        throw new InputValueError(
          `Load skill ${JSON.stringify(name)} with load_skill before reading its files.`,
        );
      }
      // Lookup in the preloaded mapping: no disk access or path traversal here.
      const content = Object.hasOwn(skill.resources, path) ? skill.resources[path] : undefined;
      if (content === undefined) {
        const available = Object.keys(skill.resources).join(", ") || "none";
        throw new InputValueError(
          `Skill ${JSON.stringify(name)} has no file ${JSON.stringify(path)}. Available files: ${available}.`,
        );
      }
      console.log(`Tool: Read skill file ${name}/${path}.`);
      return content;
    },
    {
      name: "read_skill_file",
      description: `Read a reference file bundled with an active skill.

name is an active skill; path is copied exactly from that skill's file list,
for example "references/guide.md". Load the skill first. Read-only.`,
      schema: z.object({ name: z.string(), path: z.string() }),
    },
  );

  return [loadSkill, readSkillFile];
}
