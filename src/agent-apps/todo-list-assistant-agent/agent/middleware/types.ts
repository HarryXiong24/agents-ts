/** The request and handler shapes shared by the tool-call wrappers. */

import type { ToolCall, ToolMessage } from "@langchain/core/messages";
import type { RunnableConfig } from "@langchain/core/runnables";
import type { StructuredToolInterface } from "@langchain/core/tools";

import type { AgentStateValue } from "../state.js";

/** A registered tool; tools built with tool() also carry optional metadata. */
export type AppTool = StructuredToolInterface & { metadata?: Record<string, unknown> };

/** One tool call plus everything needed to execute it. */
export interface ToolCallRequest {
  readonly toolCall: ToolCall;
  /** Undefined when the model named a tool that is not registered. */
  readonly tool: AppTool | undefined;
  /** State before this batch, with this call isolated in the last AIMessage. */
  readonly state: AgentStateValue;
  /** The graph's config for this task, passed on to the tool's runtime. */
  readonly config: RunnableConfig;
}

/** Continue with the next wrapper, or finally execute the tool. */
export type ToolCallHandler = (request: ToolCallRequest) => Promise<ToolMessage>;
