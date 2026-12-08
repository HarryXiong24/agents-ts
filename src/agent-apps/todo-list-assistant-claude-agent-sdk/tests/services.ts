/** The services buildOptions needs, over a test data directory. */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { ActiveSkills } from "../agent/active-skills.js";
import type { AskHuman } from "../agent/approval.js";
import { ExternalCalls } from "../agent/mcp.js";
import type { GenerateDraft } from "../agent/draft.js";
import { TodoDrafts } from "../agent/drafts.js";
import type { Services } from "../agent/runtime.js";
import { writeSkillPlugin, type Skills } from "../agent/skills.js";
import { ToolBatches, batchRules } from "../agent/tool-batches.js";
import { ToolHistory } from "../agent/tool-history.js";
import { createToolServer, type ToolServer } from "../agent/tools/index.js";
import { TurnControl } from "../agent/turn-control.js";
import {
  TURN_LIMITS,
  activeSkillsDatabase,
  skillsPlugin,
  todoDraftsDatabase,
  todosDatabase,
  toolHistoryDatabase,
  type DataPaths,
  type McpConfig,
} from "../config/index.js";

/** Options for testServices; each has a safe default. */
interface TestServiceOptions {
  readonly conversationId?: string;
  /** By default every protected call is rejected, so no test deletes by accident. */
  readonly askHuman?: AskHuman;
  /** By default draft generation fails without calling any model. */
  readonly generateDraft?: GenerateDraft;
  readonly batches?: ToolBatches;
  /** The tool-call limit per input; TURN_LIMITS by default. */
  readonly maxToolCalls?: number;
  /** External MCP servers; none by default. */
  readonly mcp?: McpConfig;
  /** Skills, written to the data directory's plugin; none by default. */
  readonly skills?: Skills;
}

/** The services, plus the turn control a ClaudeSession of the test receives. */
export function testServices(
  paths: DataPaths,
  options: TestServiceOptions = {},
): Services & { turn: TurnControl } {
  const conversationId = options.conversationId ?? "c";
  const history = new ToolHistory(toolHistoryDatabase(paths), conversationId);
  const drafts = new TodoDrafts(todoDraftsDatabase(paths), conversationId);
  const generateDraft =
    options.generateDraft ?? (() => Promise.reject(new Error("No draft model in this test.")));
  const batches = options.batches ?? new ToolBatches();
  const turn = new TurnControl(batches, options.maxToolCalls ?? TURN_LIMITS.maxToolCalls);
  const skills = options.skills ?? new Map();
  const active = new ActiveSkills(activeSkillsDatabase(paths), conversationId);
  return {
    toolServer: createToolServer({
      todosDatabase: todosDatabase(paths),
      history,
      drafts,
      generateDraft,
      turn,
      skills: { skills, active },
    }),
    history,
    askHuman: options.askHuman ?? (() => Promise.resolve("reject")),
    drafts,
    rules: batchRules(batches, drafts, history, turn),
    external: new ExternalCalls(options.mcp ?? { servers: {} }),
    skills: { plugin: writeSkillPlugin(skills, skillsPlugin(paths)), active },
    turn,
  };
}

/**
 * Call the served tools as Claude Code does: through an MCP client connected
 * to the in-process server, so each result is exactly what the model would
 * receive, after the tool wrappers. `id` is the tool call ID Claude Code sends.
 */
export async function connectTools(toolServer: ToolServer) {
  const client = new Client({ name: "test", version: "0.0.0" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await toolServer.server.instance.connect(serverSide);
  await client.connect(clientSide);
  let counter = 0;
  return {
    call: async (name: string, args: Record<string, unknown> = {}, id = `t${++counter}`) =>
      (await client.callTool({
        name,
        arguments: args,
        _meta: { "claudecode/toolUseId": id },
      })) as ToolCallResult,
    close: () => client.close(),
  };
}

/** The parts of a tool result the tests read. */
export interface ToolCallResult {
  content: { type: string; text: string }[];
  isError?: boolean;
  _meta?: Record<string, unknown>;
}
