/** Build a ReAct graph with summaries, tool records, and an optional draft branch. */

import type { StructuredToolInterface } from "@langchain/core/tools";
import type { BaseCheckpointSaver } from "@langchain/langgraph";
import { END, START, StateGraph } from "@langchain/langgraph";

import { AGENT_CONFIG } from "../config/index.js";
import type { TodoStore } from "./memory.js";
import type { ChatModel } from "./model.js";
import { DraftNode } from "./nodes/draft.js";
import { ModelNode, routeAfterModel, type ToolBoundModel } from "./nodes/model.js";
import { SummarizeNode } from "./nodes/summarize.js";
import { ToolsNode, routeAfterTools } from "./nodes/tools.js";
import type { SkillRegistry } from "./skills.js";
import { AgentState } from "./state.js";
import { createTools } from "./tools/index.js";

export interface BuildGraphOptions {
  readonly store: TodoStore;
  /** Restore and save state by thread_id; isolated tests may omit it. */
  readonly checkpointer?: BaseCheckpointSaver;
  readonly skills?: SkillRegistry;
  readonly mcpTools?: readonly StructuredToolInterface[];
}

/** Bind fixed dependencies once and compile a checkpoint-aware ReAct loop. */
export function buildGraph(model: ChatModel, options: BuildGraphOptions) {
  const agentConfig = AGENT_CONFIG;
  const skills = options.skills ?? new Map();
  // Node objects hold fixed resources; conversation data remains in AgentState.
  const tools = [...createTools(options.store, skills), ...(options.mcpTools ?? [])];
  const modelNode = new ModelNode(
    model.bindTools!(tools) as ToolBoundModel,
    agentConfig,
    options.store,
    skills,
  );
  const summaryNode = new SummarizeNode(model, agentConfig);
  const draftNode = new DraftNode(model);
  const toolsNode = new ToolsNode(tools, agentConfig);

  const graph = new StateGraph(AgentState)
    // Nodes: registration keys match the node method names.
    .addNode("summarize", summaryNode.summarize)
    .addNode("model", modelNode.model)
    .addNode("tools", toolsNode.tools)
    .addNode("draft", draftNode.draft)
    // Check once per new user turn; never summarize inside an active tool loop.
    .addEdge(START, "summarize")
    .addEdge("summarize", "model")
    .addConditionalEdges("model", routeAfterModel, ["tools", END])
    .addConditionalEdges("tools", routeAfterTools, ["model", "draft", END])
    .addEdge("draft", END);

  // Bind a default step limit for direct invocations and the console.
  return graph
    .compile({ checkpointer: options.checkpointer })
    .withConfig({ recursionLimit: agentConfig.recursionLimit });
}

export type TodoGraph = ReturnType<typeof buildGraph>;
