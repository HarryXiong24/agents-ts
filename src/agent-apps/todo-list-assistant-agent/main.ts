/** Compose checkpoint storage, console interaction, the model, and the graph. */

import { mkdirSync } from "node:fs";
import path from "node:path";

import { SqliteSaver } from "@langchain/langgraph-checkpoint-sqlite";
import type { StructuredToolInterface } from "@langchain/core/tools";

import { CHECKPOINTS_FILE, listThreads } from "./agent/checkpoints.js";
import { buildGraph } from "./agent/graph.js";
import { McpConnections, McpServerError } from "./agent/mcp.js";
import { TodoStore } from "./agent/memory.js";
import { createModel } from "./agent/model.js";
import { loadSkills } from "./agent/skills.js";
import { createTools } from "./agent/tools/index.js";
import { SKILLS_DIR, loadConfig } from "./config/index.js";
import { chat, selectThread } from "./console.js";
import { InputClosedError, ReadlineTerminal, type Terminal } from "./terminal.js";

/** A startup problem the user can fix; printed without a stack trace. */
class StartupError extends Error {
  override name = "StartupError";
}

/** Keep the SQLite saver open for the entire graph and console lifetime. */
export async function main(terminal: Terminal = new ReadlineTerminal()): Promise<void> {
  mkdirSync(path.dirname(CHECKPOINTS_FILE), { recursive: true });
  // The saver creates its tables on first use. Closing its database ends the session.
  const checkpointer = SqliteSaver.fromConnString(CHECKPOINTS_FILE);
  try {
    const threadId = await selectThread(listThreads(checkpointer), terminal);
    if (threadId === null) {
      console.log("Goodbye!");
      return;
    }

    // Browsing the menu and exiting do not need a model or an API key.
    let settings;
    let model;
    let skills;
    try {
      settings = loadConfig();
      model = createModel(settings.model);
      // A malformed skill is a SkillLoadError and stops here.
      skills = loadSkills(SKILLS_DIR);
    } catch (error) {
      throw new StartupError(`Startup failed: ${(error as Error).message}`, { cause: error });
    }

    const store = new TodoStore();
    // MCP sessions stay open for the whole chat and close on exit.
    const reserved = new Set(createTools(store, skills).map((item) => item.name));
    let connections: McpConnections;
    let mcpTools: StructuredToolInterface[];
    try {
      ({ connections, tools: mcpTools } = await McpConnections.open(settings.mcp, reserved));
    } catch (error) {
      if (error instanceof McpServerError) {
        throw new StartupError(`Startup failed: ${error.message}`, { cause: error });
      }
      throw error;
    }
    try {
      if (mcpTools.length > 0) {
        console.log(`MCP tools: ${mcpTools.map((item) => item.name).join(", ")}`);
      }
      // Build the graph with every fixed dependency bound, then begin chat.
      const graph = buildGraph(model, { store, checkpointer, skills, mcpTools });
      await chat(graph, terminal, threadId);
    } finally {
      await connections.close();
    }
  } catch (error) {
    if (error instanceof InputClosedError) {
      console.log("\nGoodbye!");
      return;
    }
    throw error;
  } finally {
    checkpointer.db.close();
    terminal.close();
  }
}

// Run only when started directly, not when a test imports this module.
if (import.meta.filename === process.argv[1]) {
  main().catch((error: unknown) => {
    if (error instanceof StartupError) {
      console.error(error.message);
    } else {
      console.error(error);
    }
    process.exitCode = 1;
  });
}
