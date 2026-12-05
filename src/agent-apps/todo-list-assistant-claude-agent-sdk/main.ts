/**
 * Choose a conversation, then compose the Groq bridge, the local tools, the
 * Claude Code session and the console.
 */

import { lastTurnFinished, listConversations } from "./agent/conversations.js";
import { startModelBridge } from "./agent/model/index.js";
import { ClaudeSession, buildOptions } from "./agent/runtime.js";
import { createToolServer } from "./agent/tools/index.js";
import {
  loadConfig,
  loadPaths,
  plansDatabase,
  prepareDirectories,
  workspace,
} from "./config/index.js";
import { chat, selectConversation } from "./console.js";
import { InputClosedError, ReadlineTerminal } from "./terminal.js";

async function main(): Promise<void> {
  const terminal = new ReadlineTerminal();
  try {
    await run(terminal);
  } catch (error) {
    if (!(error instanceof InputClosedError)) {
      throw error;
    }
    console.log();
  } finally {
    terminal.close();
    console.log("Assistant: Goodbye!");
  }
}

async function run(terminal: ReadlineTerminal): Promise<void> {
  const paths = loadPaths();
  prepareDirectories(paths);

  // Browsing the menu and exiting read only transcript files: no model, no key.
  const conversations = await listConversations(workspace(paths));
  const selection = await selectConversation(conversations, terminal);
  if (!selection) {
    return;
  }

  let settings;
  try {
    settings = loadConfig();
  } catch (error) {
    console.error(`Startup failed: ${(error as Error).message}`);
    process.exitCode = 1;
    return;
  }
  const unfinished = selection.saved && !(await lastTurnFinished(selection.id, workspace(paths)));

  // The bridge must be listening before Claude Code sends its first request.
  const bridge = await startModelBridge(settings.model);
  const session = new ClaudeSession(
    buildOptions(settings, bridge, createToolServer(plansDatabase(settings)), selection),
  );
  try {
    await chat(session, terminal, { title: selection.title, unfinished });
  } finally {
    // Closing lets Claude Code exit normally after writing the transcript.
    await session.close();
    await bridge.close();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
