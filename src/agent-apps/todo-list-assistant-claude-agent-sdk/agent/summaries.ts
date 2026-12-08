/**
 * Rolling conversation summaries through Claude Code's own compaction.
 *
 * Claude Code can replace older messages with a summary by itself ("compaction"),
 * but it does so automatically only when the conversation nears the model's
 * context window, and that window cannot be set below 100,000 tokens. The
 * application therefore decides when to summarize, using its own small
 * threshold, and asks Claude Code to do it with the `/compact` command.
 *
 * Claude Code writes the summary with its own prompt (the instructions below are
 * added to it), replaces the older messages in its history and in the saved
 * transcript, and keeps only the latest exchange verbatim. A resumed
 * conversation starts from that summary.
 */

import { getSessionMessages, type SessionMessage } from "@anthropic-ai/claude-agent-sdk";

import type { SummaryConfig } from "../config/index.js";
import { SUMMARY_PROMPT } from "./prompts.js";

/**
 * Finished turns needed before a summary is worth making: at least one older
 * turn besides the two most recent ones, as in the Python learning path.
 */
export const MIN_FINISHED_TURNS = 3;

/** What a session must offer to be summarized. */
export interface Compactable {
  compact(instructions: string): Promise<CompactInfo>;
}

/** Claude Code's own token counts before and after the summary. */
export interface CompactInfo {
  readonly preTokens: number;
  readonly postTokens: number | undefined;
}

/** The text of one message content: plain text, tool calls and tool results. */
function contentText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return JSON.stringify(content ?? "");
  }
  return content
    .map((block: { type?: string; text?: string; content?: unknown }) =>
      block.type === "text"
        ? (block.text ?? "")
        : block.type === "tool_result"
          ? contentText(block.content)
          : JSON.stringify(block),
    )
    .join("\n");
}

/**
 * A rough token count: four characters per token plus three per message, the
 * same rule of thumb as LangChain's count_tokens_approximately. It is not the
 * provider's tokenizer and is only used to decide when to summarize.
 */
export function estimateTokens(texts: readonly string[]): number {
  return texts.reduce((total, text) => total + Math.ceil(text.length / 4) + 3, 0);
}

/**
 * Claude Code records a local command such as `/compact` and its output as user
 * messages wrapped in these tags. They are bookkeeping, not conversation.
 */
const COMMAND_RECORD = /^<(command-name|local-command-stdout|local-command-caveat)>/;

/**
 * The user and assistant texts that Claude Code saved since the last summary.
 * After a summary, the saved conversation starts with the summary message, so
 * the summary itself is counted, as in the Python version. Records of the
 * `/compact` command are left out.
 */
export function savedTexts(messages: readonly SessionMessage[]): string[] {
  return messages
    .filter((message) => message.type === "user" || message.type === "assistant")
    .map((message) => contentText((message.message as { content?: unknown } | null)?.content))
    .filter((text) => !COMMAND_RECORD.test(text));
}

/** Turns that ended with the model's answer (stop_reason "end_turn"). */
export function finishedTurns(messages: readonly SessionMessage[]): number {
  return messages.filter(
    (message) =>
      message.type === "assistant" &&
      (message.message as { stop_reason?: unknown } | null)?.stop_reason === "end_turn",
  ).length;
}

/** Summarize when the estimate reaches the threshold and there are enough finished turns. */
export function summaryDue(
  messages: readonly SessionMessage[],
  input: string,
  config: SummaryConfig,
): boolean {
  return (
    finishedTurns(messages) >= MIN_FINISHED_TURNS &&
    estimateTokens([...savedTexts(messages), input]) >= config.triggerTokens
  );
}

/** Checks one conversation before each input and summarizes it when due. */
export class Summarizer {
  constructor(
    private readonly config: SummaryConfig,
    private readonly conversationId: string,
    /** Claude Code's working directory, which groups the transcripts. */
    private readonly dir: string,
  ) {}

  /**
   * Read the saved messages and, when a summary is due, compact the session
   * before the input is sent. Returns whether a summary was made.
   */
  async summarizeIfDue(session: Compactable, input: string): Promise<boolean> {
    const messages = await getSessionMessages(this.conversationId, { dir: this.dir });
    if (!summaryDue(messages, input, this.config)) {
      return false;
    }
    await session.compact(SUMMARY_PROMPT);
    return true;
  }
}
