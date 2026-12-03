/** Call the tool-enabled model and route its response to tools or turn completion. */

import { AIMessage, SystemMessage, type BaseMessage } from "@langchain/core/messages";
import type { Runnable } from "@langchain/core/runnables";
import { END } from "@langchain/langgraph";

import type { AgentConfig } from "../../config/index.js";
import type { TodoStore } from "../memory.js";
import { buildSkillsPrompt, buildSystemPrompt } from "../prompts.js";
import type { SkillRegistry } from "../skills.js";
import type { AgentStateUpdate, AgentStateValue } from "../state.js";

/** A chat model after bindTools: messages in, one AI message out. */
export type ToolBoundModel = Runnable<BaseMessage[], AIMessage>;

/** Keep a tool-bound model available for every execution of the model step. */
export class ModelNode {
  constructor(
    private readonly boundModel: ToolBoundModel,
    private readonly agentConfig: AgentConfig,
    private readonly store: TodoStore,
    private readonly skills: SkillRegistry = new Map(),
  ) {}

  /** Return the model's next message using current todos and conversation context. */
  model = async (state: AgentStateValue): Promise<AgentStateUpdate> => {
    const used = state.model_calls_this_turn ?? 0;
    if (used >= this.agentConfig.maxModelCallsPerTurn) {
      // A plain final message routes to END without another model request.
      return {
        messages: [
          new AIMessage(
            "This turn reached the model-call limit " +
              `(${this.agentConfig.maxModelCallsPerTurn}). ` +
              "Completed tool results and saved todos were kept. " +
              "Send a new message to continue.",
          ),
        ],
      };
    }
    // Reload SQLite before every model call, including after tool writes.
    let system = buildSystemPrompt(
      this.store.loadTodos(),
      state.summary ?? "",
      state.todo_draft ?? null,
    );
    if (this.skills.size > 0) {
      // State keeps names, while fixed resources keep the current skill text.
      const active = (state.active_skills ?? []).filter((name) => this.skills.has(name));
      system += `\n\n${buildSkillsPrompt(this.skills, active)}`;
    }
    // Send system instructions with each request without appending to history.
    const response = await this.boundModel.invoke([new SystemMessage(system), ...state.messages]);
    // The messages reducer appends new message IDs and replaces matching IDs.
    // Commit usage with the result. A failed invocation returns no update;
    // this counts completed calls, not HTTP attempts or provider retries.
    return { messages: [response], model_calls_this_turn: used + 1 };
  };
}

/** Route tool requests to execution, otherwise end the turn without changing State. */
export function routeAfterModel(state: AgentStateValue): "tools" | typeof END {
  const last = state.messages.at(-1);
  if (last !== undefined && AIMessage.isInstance(last) && (last.tool_calls?.length ?? 0) > 0) {
    return "tools";
  }
  // END ("__end__") finishes this invocation; it is not a registered node.
  return END;
}
