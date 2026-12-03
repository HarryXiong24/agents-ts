/** Assemble the agent's tools and bind the model, store and skills they depend on. */

import type { StructuredToolInterface } from "@langchain/core/tools";

import type { TodoStore } from "../memory.js";
import type { ChatModel } from "../model.js";
import type { SkillRegistry } from "../skills.js";
import { calculate } from "./calculator.js";
import { createDraftTool } from "./draft.js";
import { getToolHistory } from "./history.js";
import { createSkillTools } from "./skills.js";
import { getCurrentTime } from "./time.js";
import { createTodoTools } from "./todos.js";

/**
 * Return tools in registration order, with one model-bound draft tool.
 * createAgent uses this list for both model binding and local execution.
 * Adding a tool here does not require changing the agent's internal edges.
 */
export function createTools(
  model: ChatModel,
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
    getToolHistory,
    createDraftTool(model),
  ];
  // Skill tools exist only when the application ships at least one skill.
  if (skills.size > 0) {
    tools.push(...(createSkillTools(skills) as unknown as StructuredToolInterface[]));
  }
  return tools;
}
