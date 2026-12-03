/** Build the standard agent loop and compose its application middleware. */

import type { StructuredToolInterface } from "@langchain/core/tools";
import type { BaseCheckpointSaver } from "@langchain/langgraph";
import { createAgent, humanInTheLoopMiddleware, summarizationMiddleware } from "langchain";

import { AGENT_CONFIG } from "../config/index.js";
import { approvalNames } from "./mcp.js";
import type { TodoStore } from "./memory.js";
import {
  contextMiddleware,
  draftPresentationMiddleware,
  historyMiddleware,
  skillsMiddleware,
  toolExecutionMiddleware,
  turnControlMiddleware,
} from "./middleware/index.js";
import type { ChatModel } from "./model.js";
import { SUMMARY_PROMPT, SYSTEM_PROMPT } from "./prompts.js";
import type { SkillRegistry } from "./skills.js";
import { AgentState } from "./state.js";
import { createTools } from "./tools/index.js";

export interface BuildAgentOptions {
  readonly store: TodoStore;
  /** Restore and save state by thread_id; isolated tests may omit it. */
  readonly checkpointer?: BaseCheckpointSaver;
  readonly skills?: SkillRegistry;
  readonly mcpTools?: readonly StructuredToolInterface[];
}

/** Delegate nodes and edges to createAgent; fixed resources are bound only here. */
export function buildAgent(model: ChatModel, options: BuildAgentOptions) {
  const settings = AGENT_CONFIG;
  const skills = options.skills ?? new Map();
  const mcpTools = options.mcpTools ?? [];
  // MCP tools are external; each server's tools pause for approval by default.
  const approval = [...settings.approvalTools, ...approvalNames(mcpTools)];
  // Middleware hook order:
  // - before*: earlier in the list runs first.
  // - after*: later in the list runs first.
  // - wrap*: earlier in the list is the outer layer; enters first, exits last.
  // Only middleware implementing the corresponding hook participates.
  // TurnControl.afterModel checks a batch before HITL can pause it, and its
  // wrapModelCall is the outermost model wrapper, so the limit check runs first.
  // Context is outside Skills: Context sets the system prompt, then Skills
  // appends the catalog and active instructions to it.
  const middleware = [
    humanInTheLoopMiddleware({
      interruptOn: Object.fromEntries(
        approval.map((name) => [name, { allowedDecisions: ["approve", "reject"] as const }]),
      ),
    }),
    turnControlMiddleware(settings),
    historyMiddleware(),
    summarizationMiddleware({
      model,
      trigger: { tokens: settings.summaryTriggerTokens },
      keep: { messages: settings.summaryKeepMessages },
      summaryPrompt: SUMMARY_PROMPT,
    }),
    contextMiddleware(options.store),
    skillsMiddleware(skills),
    toolExecutionMiddleware(),
    draftPresentationMiddleware(),
  ] as const;
  const agent = createAgent({
    model,
    tools: [...createTools(model, options.store, skills), ...mcpTools],
    systemPrompt: SYSTEM_PROMPT,
    stateSchema: AgentState,
    middleware,
    ...(options.checkpointer ? { checkpointer: options.checkpointer } : {}),
    name: "todo_list_assistant_create_agent",
  });
  return agent.withConfig({ recursionLimit: settings.recursionLimit });
}

export type TodoAgent = ReturnType<typeof buildAgent>;
