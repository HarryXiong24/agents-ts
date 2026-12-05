/**
 * Saved conversations: Claude Code's own session transcripts.
 *
 * Claude Code writes every message of a session to a JSONL transcript under
 * CLAUDE_CONFIG_DIR/projects/<working directory>/<session id>.jsonl as the
 * conversation runs. The application stores no history of its own: it lists
 * those sessions, starts a new one with an ID and a title, or resumes one by ID.
 *
 * The SDK functions used here read the files from this process and need no
 * model. They find the files through process.env.CLAUDE_CONFIG_DIR, which
 * prepareDirectories() sets.
 */

import { randomUUID } from "node:crypto";

import {
  getSessionMessages,
  listSessions,
  type Options,
  type SessionMessage,
} from "@anthropic-ai/claude-agent-sdk";

/** A saved conversation as the menu shows it. */
export interface Conversation {
  /** Claude Code's session ID (a UUID). */
  readonly id: string;
  /** The name given when the conversation was created. */
  readonly title: string;
}

/** The conversation chosen at startup: a saved one, or a new one with its name. */
export interface Selection extends Conversation {
  readonly saved: boolean;
}

/**
 * The saved conversations of this application, most recently used first.
 *
 * `dir` is Claude Code's working directory: transcripts are grouped by it, so
 * sessions from other projects never appear.
 */
export async function listConversations(dir: string): Promise<Conversation[]> {
  const sessions = await listSessions({ dir, includeWorktrees: false });
  return sessions
    .sort((a, b) => b.lastModified - a.lastModified)
    .map((info) => ({
      id: info.sessionId,
      // customTitle is the title set when the session started; summary is the
      // fallback Claude Code derives (a generated summary or the first input).
      title: (info.customTitle ?? info.summary).replace(/\s+/g, " ").trim(),
    }));
}

/** A new conversation: the ID is chosen here, so it is known before the first input. */
export function newConversation(title: string): Selection {
  return { id: randomUUID(), title, saved: false };
}

/**
 * Session options for the selected conversation.
 *
 * A new conversation passes its own `sessionId` and `title`; a saved one passes
 * `resume`, and Claude Code loads its transcript before the first input.
 * Claude Code then appends every new message to the same transcript.
 */
export function sessionOptions(selection: Selection): Partial<Options> {
  return selection.saved
    ? { persistSession: true, resume: selection.id }
    : { persistSession: true, sessionId: selection.id, title: selection.title };
}

/**
 * True when the last saved turn ended with the model's answer.
 *
 * An answer is an assistant message with stop_reason "end_turn". A turn that
 * failed ends with Claude Code's error message instead (model "<synthetic>",
 * another stop reason), and a turn stopped during a tool call ends with the
 * tool request or its result.
 */
export function endsWithAnswer(messages: readonly SessionMessage[]): boolean {
  const last = messages.at(-1);
  if (!last || last.type !== "assistant") {
    return messages.length === 0;
  }
  const message = last.message as { stop_reason?: unknown } | null;
  return message?.stop_reason === "end_turn";
}

/** Read the saved messages of one conversation and check how its last turn ended. */
export async function lastTurnFinished(id: string, dir: string): Promise<boolean> {
  return endsWithAnswer(await getSessionMessages(id, { dir }));
}
