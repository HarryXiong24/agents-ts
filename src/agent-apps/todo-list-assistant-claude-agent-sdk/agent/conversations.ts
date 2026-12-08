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

import { DRAFT_TOOL_NAME } from "./tools/draft.js";
import { localToolName } from "./tools/index.js";
import { TOOL_LIMIT_MESSAGE } from "./turn-control.js";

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
 * tool request or its result. Two tool results end a turn on purpose: a
 * successful draft request's (tools/draft.ts), and the refusal of a batch over
 * the tool-call limit, which the console answers with the limit message.
 */
export function endsWithAnswer(messages: readonly SessionMessage[]): boolean {
  const last = messages.at(-1);
  if (last?.type === "user") {
    return endsWithDraft(last, messages.at(-2)) || endsWithLimit(last);
  }
  if (!last || last.type !== "assistant") {
    return messages.length === 0;
  }
  const message = last.message as { stop_reason?: unknown } | null;
  return message?.stop_reason === "end_turn";
}

type Block = {
  type?: string;
  id?: string;
  name?: string;
  tool_use_id?: string;
  is_error?: boolean;
  content?: string | { type?: string; text?: string }[];
};

/** The content blocks of a saved message; empty for plain text. */
function blocks(message: SessionMessage | undefined): Block[] {
  const content = (message?.message as { content?: unknown } | null | undefined)?.content;
  return Array.isArray(content) ? (content as Block[]) : [];
}

/** True when `result` is the successful result of a generate_todo_draft request in `request`. */
function endsWithDraft(result: SessionMessage, request: SessionMessage | undefined): boolean {
  const block = blocks(result).find((item) => item.type === "tool_result");
  if (block === undefined || block.is_error === true || request?.type !== "assistant") {
    return false;
  }
  const call = blocks(request).find(
    (item) => item.type === "tool_use" && item.id === block.tool_use_id,
  );
  return call?.name !== undefined && localToolName(call.name) === DRAFT_TOOL_NAME;
}

/** True when `result` refuses a call of a batch over the tool-call limit. */
function endsWithLimit(result: SessionMessage): boolean {
  return blocks(result).some((block) => {
    if (block.type !== "tool_result" || block.is_error === true) {
      return false;
    }
    const text =
      typeof block.content === "string"
        ? block.content
        : (block.content ?? []).map((item) => item.text ?? "").join("");
    return text === TOOL_LIMIT_MESSAGE;
  });
}

/** Read the saved messages of one conversation and check how its last turn ended. */
export async function lastTurnFinished(id: string, dir: string): Promise<boolean> {
  return endsWithAnswer(await getSessionMessages(id, { dir }));
}
