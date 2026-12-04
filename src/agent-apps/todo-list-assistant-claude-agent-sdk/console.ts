/** Console conversation: read input, run one Claude Code turn, print the reply. */

import { TurnFailed, type ClaudeSession } from "./agent/runtime.js";
import type { Terminal } from "./terminal.js";

const EXIT_WORDS = new Set(["exit", "quit"]);

/**
 * Claude Code keeps the message history, so the console sends only the new
 * input each time; it never resends earlier messages.
 */
export async function chat(session: ClaudeSession, terminal: Terminal): Promise<void> {
  console.log("------");
  console.log("Todo List Assistant Agent is ready.\nType 'exit' to quit.");
  for (;;) {
    console.log("------");
    const text = (await terminal.ask("You: ")).trim();
    if (EXIT_WORDS.has(text.toLowerCase())) {
      return;
    }
    if (!text) {
      continue;
    }
    try {
      console.log(`Assistant: ${await session.runTurn(text)}\n`);
    } catch (error) {
      if (error instanceof TurnFailed) {
        console.log(`Assistant: This turn failed. ${error.message}\n`);
        return;
      }
      throw error;
    }
  }
}
