/**
 * Console interaction: choose a conversation, then read input, run one Claude
 * Code turn and print the reply.
 */

import { newConversation, type Conversation, type Selection } from "./agent/conversations.js";
import { TurnFailed, type ClaudeSession } from "./agent/runtime.js";
import type { Terminal } from "./terminal.js";

const EXIT_WORDS = new Set(["exit", "quit"]);

const isExit = (text: string): boolean => EXIT_WORDS.has(text.toLowerCase());

/**
 * Choose a saved conversation by its number or name a new one with 0; return
 * null to exit. The menu receives a plain list and knows nothing about where
 * Claude Code keeps its transcripts. Names are case-sensitive and trimmed; a
 * new name must not be blank or repeat a listed one.
 */
export async function selectConversation(
  conversations: readonly Conversation[],
  terminal: Terminal,
): Promise<Selection | null> {
  console.log("------");
  console.log("Conversations");
  if (conversations.length === 0) {
    console.log("No saved conversations yet.");
  }
  conversations.forEach((conversation, index) => {
    console.log(`${index + 1}. ${conversation.title}`);
  });
  console.log("0. New conversation");
  console.log("\nType 'exit' to quit.");
  console.log("------");

  const titles = new Set(conversations.map((conversation) => conversation.title));
  for (;;) {
    const choice = (await terminal.ask("Choose a conversation: ")).trim();
    if (isExit(choice)) {
      return null;
    }
    // Only plain listed numbers count: "01" or "1.0" are not positions.
    const index = /^[1-9]\d*$/.test(choice) ? Number(choice) - 1 : -1;
    const saved = conversations[index];
    if (saved) {
      return { ...saved, saved: true };
    }
    if (choice !== "0") {
      console.log("Enter a listed number, 0 to create a conversation, or 'exit'.");
      continue;
    }
    const name = (await terminal.ask("New conversation name (or 'exit' to quit): ")).trim();
    if (isExit(name)) {
      return null;
    }
    if (!name) {
      console.log("Conversation name must not be empty.");
    } else if (titles.has(name)) {
      console.log("That conversation already exists. Choose its number to continue.");
    } else {
      // Claude Code creates the transcript with this ID and title at the first input.
      return newConversation(name);
    }
  }
}

/**
 * Claude Code keeps and saves the message history, so the console sends only
 * the new input each time; it never resends earlier messages.
 *
 * `unfinished` reports a saved conversation whose last turn stopped before the
 * answer. Its saved messages, such as a completed tool result, are kept and sent
 * to the model again with the next input; Claude Code does not re-run that turn
 * by itself.
 */
export async function chat(
  session: ClaudeSession,
  terminal: Terminal,
  options: { title?: string; unfinished?: boolean } = {},
): Promise<void> {
  console.log("------");
  console.log("Todo List Assistant Agent is ready.\nType 'exit' to quit.");
  if (options.title !== undefined) {
    console.log(`Conversation: ${options.title}`);
  }
  if (options.unfinished) {
    console.log(
      "The last turn in this conversation did not finish. Its saved messages are kept;" +
        " send your next input to continue.",
    );
  }
  for (;;) {
    console.log("------");
    const text = (await terminal.ask("You: ")).trim();
    if (isExit(text)) {
      return;
    }
    if (!text) {
      continue;
    }
    try {
      console.log(`Assistant: ${await session.runTurn(text)}\n`);
    } catch (error) {
      if (error instanceof TurnFailed) {
        console.log(`Assistant: This turn failed. ${error.message}`);
        console.log("Saved messages are kept. Choose this conversation again to continue.\n");
        return;
      }
      throw error;
    }
  }
}
