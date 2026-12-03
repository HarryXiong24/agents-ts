/** Disclose the skill catalog and active skill instructions to the main model. */

import { createMiddleware } from "langchain";

import { buildSkillsPrompt } from "../prompts.js";
import type { SkillRegistry } from "../skills.js";
import { SkillsState } from "../state.js";

/** Progressive disclosure: metadata always, instructions once a skill is loaded. */
export function skillsMiddleware(skills: SkillRegistry) {
  const registry = new Map(skills);
  return createMiddleware({
    name: "SkillsMiddleware",
    stateSchema: SkillsState,
    wrapModelCall: (request, handler) => {
      if (registry.size === 0) {
        return handler(request);
      }
      // State keeps names only. A name missing after a restart is not shown.
      const active = (request.state.active_skills ?? []).filter((name) => registry.has(name));
      const section = buildSkillsPrompt(registry, active);
      // Runs inside ContextMiddleware, so it extends that fresh system prompt
      // instead of being overwritten by it.
      const base = request.systemPrompt ?? "";
      return handler({ ...request, systemPrompt: base ? `${base}\n\n${section}` : section });
    },
  });
}
