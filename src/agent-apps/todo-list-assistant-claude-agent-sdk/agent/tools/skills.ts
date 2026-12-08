/** Read the reference files bundled with an active skill. */

import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

import type { ActiveSkills } from "../active-skills.js";
import { InputError } from "../errors.js";
import { ownSkillName, type Skill, type Skills } from "../skills.js";
import { textResult } from "./result.js";

/**
 * Python's load_skill is Claude Code's own Skill tool here; only the reference
 * lookup remains application code. The handler reads the texts loaded at
 * startup: no disk access or path traversal here.
 */
export function createSkillFileTool(skills: Skills, active: ActiveSkills) {
  const find = (name: string): Skill => {
    const skill = skills.get(ownSkillName(name));
    if (skill === undefined) {
      const available = [...skills.keys()].sort().join(", ");
      throw new InputError(`Unknown skill '${name}'. Available skills: ${available}.`);
    }
    return skill;
  };

  return tool(
    "read_skill_file",
    `Read a reference file bundled with an active skill.

name is an active skill; path is copied exactly from that skill's file list,
for example "references/guide.md". Load the skill first. Read-only.`,
    { name: z.string(), path: z.string() },
    ({ name, path }) =>
      // A promise, so an invalid request rejects instead of throwing synchronously.
      new Promise((resolve) => {
        const skill = find(name);
        // A storage failure rejects the promise; the tool wrapper stops the turn.
        if (!active.load().includes(skill.name)) {
          throw new InputError(
            `Load skill '${name}' with the Skill tool before reading its files.`,
          );
        }
        const content = skill.resources.get(path);
        if (content === undefined) {
          const available = [...skill.resources.keys()].join(", ") || "none";
          throw new InputError(
            `Skill '${name}' has no file '${path}'. Available files: ${available}.`,
          );
        }
        console.log(`Tool: Read skill file ${skill.name}/${path}.`);
        resolve(textResult(content));
      }),
  );
}
