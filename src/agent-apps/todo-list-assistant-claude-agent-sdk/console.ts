/**
 * Console interaction: choose a conversation, then read input, run one Claude
 * Code turn and print the reply.
 */

import type { ApprovalRequest, Decision } from "./agent/approval.js";
import { newConversation, type Conversation, type Selection } from "./agent/conversations.js";
import { TurnFailed, TurnStopped, type ClaudeSession } from "./agent/runtime.js";
import type { Summarizer } from "./agent/summaries.js";
import { InputClosedError, type Terminal } from "./terminal.js";

const EXIT_WORDS = new Set(["exit", "quit"]);

const isExit = (text: string): boolean => EXIT_WORDS.has(text.toLowerCase());

/**
 * Explain a failed model request by its HTTP status, as Python explains the
 * Groq SDK's final error. Claude Code has already made its retries
 * (CLAUDE_CODE_MAX_RETRIES); the console starts no retry of its own. The
 * bridge reports its own timeout as 504 and a failed connection as 502.
 */
export function describeApiError(status: number | undefined): string {
  if (status === undefined) {
    return "The model API request failed. Check the provider's error details.";
  }
  if (status === 401) {
    return "Authentication failed. Check GROQ_API_KEY in the agent-local .env.";
  }
  if (status === 403) {
    return "Permission denied. Check your API key's access to the selected model.";
  }
  if (status === 404) {
    return "Model or endpoint not found. Check AGENT_MODEL and GROQ_BASE_URL.";
  }
  if (status === 400 || status === 422) {
    return (
      "The provider rejected the request. Check the model's supported request " +
      "format, tool arguments, and structured-output settings."
    );
  }
  if (status === 429) {
    return "The provider rate limit or quota was reached. Wait or check your quota before trying again.";
  }
  if (status === 504) {
    return "The model request timed out. Check the connection and configured timeout.";
  }
  if (status === 502) {
    return "Could not connect to the model provider. Check your network and GROQ_BASE_URL.";
  }
  if (status >= 500) {
    return "The model provider reported a server error. Try again later.";
  }
  return `The provider request failed with HTTP ${status}. Check its error details.`;
}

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
 * The human side of tool approval. Claude Code waits inside the turn while
 * `ask` shows the request and reads a decision, so approval answers never
 * become chat messages.
 */
export class ApprovalPrompt {
  /** Set when the user left at the prompt; the chat ends after this turn. */
  left = false;

  constructor(private readonly terminal: Terminal) {}

  readonly ask = async (request: ApprovalRequest): Promise<Decision> => {
    console.log("------");
    console.log("Human approval required");
    console.log(`Tool: ${request.toolName}`);
    console.log(`Call ID: ${request.toolUseId}`);
    console.log("Arguments:");
    console.log(JSON.stringify(request.args, null, 2));
    for (;;) {
      let choice: string;
      try {
        choice = (await this.terminal.ask("Approve this call? [y/n/exit]: ")).trim().toLowerCase();
      } catch (error) {
        // Ctrl+C or Ctrl+D at the prompt is the same as exit.
        if (!(error instanceof InputClosedError)) {
          throw error;
        }
        choice = "exit";
      }
      if (choice === "y" || choice === "yes" || choice === "n" || choice === "no") {
        console.log("------");
        return choice.startsWith("y") ? "approve" : "reject";
      }
      if (isExit(choice)) {
        this.left = true;
        return "exit";
      }
      console.log("Enter y to approve, n to reject, or exit to stop this turn.");
    }
  };
}

/**
 * Claude Code keeps and saves the message history, so the console sends only
 * the new input each time; it never resends earlier messages.
 *
 * `unfinished` reports a saved conversation whose last turn stopped before the
 * answer. Its saved messages, such as a completed tool result, are kept and sent
 * to the model again with the next input; Claude Code does not re-run that turn
 * by itself.
 *
 * With a `summarizer`, each input may first replace older conversation with a
 * summary. The summary text is not printed; a short notice follows the answer.
 *
 * With `approvals`, a protected tool call asks for a decision during the turn.
 * Leaving at that prompt refuses the call, stops the turn and ends the chat.
 *
 * A failed model request or a database failure also ends the chat, as in
 * Python; the saved messages are kept for the next start.
 */
export async function chat(
  session: ClaudeSession,
  terminal: Terminal,
  options: {
    title?: string;
    unfinished?: boolean;
    summarizer?: Summarizer;
    approvals?: ApprovalPrompt;
  } = {},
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
    let summarized = false;
    try {
      summarized = (await options.summarizer?.summarizeIfDue(session, text)) ?? false;
      console.log(`Assistant: ${await session.runTurn(text)}\n`);
      if (summarized) {
        console.log("Context: Earlier conversation summarized; the latest exchange kept.\n");
      }
    } catch (error) {
      if (error instanceof TurnFailed && options.approvals?.left) {
        // Claude Code ends a turn that a denial interrupts without an answer.
        if (summarized) {
          console.log("Context: Earlier conversation summarized; the latest exchange kept.");
        }
        console.log("The tool call was not approved or executed, and this turn stopped.");
        console.log("Choose this conversation again to continue.\n");
        return;
      }
      if (error instanceof TurnStopped) {
        console.log(`Assistant: ${error.message}`);
        console.log("Saved messages are kept. Choose this conversation again to continue.\n");
        return;
      }
      if (error instanceof TurnFailed && error.apiStatus !== undefined) {
        console.log(
          `Assistant: This turn failed. ${describeApiError(error.apiStatus)} Details: ${error.message}`,
        );
        console.log("Saved messages are kept. Choose this conversation again to continue.\n");
        return;
      }
      if (error instanceof TurnFailed) {
        console.log(`Assistant: This turn failed. ${error.message}`);
        console.log("Saved messages are kept. Choose this conversation again to continue.\n");
        return;
      }
      throw error;
    }
  }
}
