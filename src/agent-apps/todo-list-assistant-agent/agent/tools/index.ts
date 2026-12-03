/** Assemble and export the local tools shared by the model and tools node. */

import type { StructuredToolInterface } from "@langchain/core/tools";

import type { TodoStore } from "../memory.js";
import type { SkillRegistry } from "../skills.js";
import { calculate } from "./calculator.js";
import { generateTodoDraft } from "./draft.js";
import { getToolHistory } from "./history.js";
import { createSkillTools } from "./skills.js";
import { getCurrentTime } from "./time.js";
import { createTodoTools } from "./todos.js";

/**
 * All tools run locally. Both model binding and the tools node use this list.
 * Adding a tool here does not require changing the graph's edges. Skill tools
 * are appended only when the application ships at least one skill.
 */
export function createTools(
  store: TodoStore,
  skills: SkillRegistry = new Map(),
): StructuredToolInterface[] {
  const { saveTodo, deleteTodo, listTodos } = createTodoTools(store);
  const tools: StructuredToolInterface[] = [
    getCurrentTime,
    calculate,
    saveTodo,
    deleteTodo,
    listTodos,
    generateTodoDraft,
    getToolHistory,
  ];
  if (skills.size > 0) {
    tools.push(...createSkillTools(skills));
  }
  return tools;
}

export {
  calculate,
  createSkillTools,
  createTodoTools,
  generateTodoDraft,
  getCurrentTime,
  getToolHistory,
};
