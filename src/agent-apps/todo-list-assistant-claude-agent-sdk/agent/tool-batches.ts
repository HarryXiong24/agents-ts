/**
 * Which tool calls the model requested together in one reply.
 *
 * Claude Code runs a reply's tool calls one after another, and its permission
 * step sees only the call about to run: not the calls requested with it, and
 * the transcript does not have them yet either. The model bridge sees each
 * whole reply before Claude Code receives it, so it records the batch here,
 * and batchRules() reads it in the permission step, before any call of the
 * batch runs.
 */

import type { BatchRules } from "./approval.js";
import { SKILL_TOOL_NAME } from "./skills.js";
import type { TodoDrafts } from "./drafts.js";
import type { ToolHistory } from "./tool-history.js";
import { DRAFT_TOOL_NAME } from "./tools/draft.js";
import { HISTORY_TOOL_NAME } from "./tools/history.js";
import { localToolName } from "./tools/index.js";
import type { TurnControl } from "./turn-control.js";

/** One requested call as the bridge reads it from the model's reply. */
export interface RequestedCall {
  /** The call ID; Claude Code keeps it as the tool_use ID. */
  readonly id: string;
  /** The name the model used, such as mcp__todo__save_todo. */
  readonly name: string;
}

/** Only the batches of the most recent calls are kept. */
const KEPT_CALLS = 100;

export class ToolBatches {
  /** Call ID -> every call in the same reply, itself included. */
  private readonly batches = new Map<string, readonly RequestedCall[]>();

  /** Remember one reply's calls; the bridge calls this before answering Claude Code. */
  readonly record = (calls: readonly RequestedCall[]): void => {
    const batch = [...calls];
    for (const call of calls) {
      this.batches.set(call.id, batch);
    }
    // A Map iterates in insertion order, so the first key is the oldest.
    for (const id of this.batches.keys()) {
      if (this.batches.size <= KEPT_CALLS) {
        break;
      }
      this.batches.delete(id);
    }
  };

  /** The calls requested with this one, itself included; undefined if unknown. */
  batchOf(id: string): readonly RequestedCall[] | undefined {
    return this.batches.get(id);
  }
}

/** What the model reads for every call of a batch that mixes a draft request with other calls. */
const MIXED_BATCH_MESSAGE =
  "Call generate_todo_draft alone in its batch. No tools in this batch were executed.";

/** The same for a skill load; Python's load_skill is Claude Code's Skill tool here. */
const SKILL_BATCH_MESSAGE = `Call ${SKILL_TOOL_NAME} alone in its batch. No tools in this batch were executed.`;

/**
 * The batch rules of the permission step, in Python's order, for the first and
 * every later call of a batch:
 *
 * 1. A batch that requests a draft clears the older draft, whatever happens
 *    next: a failed or refused replacement must not leave it active.
 * 2. A batch over the turn's tool-call limit is not run at all. Its calls are
 *    let through without asking; their tool wrapper refuses them and ends the
 *    turn (tools/index.ts), so no model call follows.
 * 3. A draft request must be alone in its batch: drafting ends the turn, so
 *    another call's follow-up would be skipped, and a save requested with the
 *    draft would write before the draft is shown. Every call of a mixed batch
 *    is refused here. A refused call reaches neither its tool nor the approval
 *    prompt, and no PostToolUse hook sees it, so its refusal is recorded here.
 *    Each refused call's result is this explanation.
 * 4. A skill load must be alone in its batch too: the other calls would run
 *    before the skill's instructions arrive, and read_skill_file would find
 *    the skill not yet active. A mixed batch is refused the same way.
 *
 * The batch was recorded before Claude Code ran any of it, so a call is judged
 * with its whole batch even when it comes first.
 */
export function batchRules(
  batches: ToolBatches,
  drafts: TodoDrafts,
  history: ToolHistory,
  turn: TurnControl,
): BatchRules {
  return (name, input, toolUseId) => {
    const batch = batches.batchOf(toolUseId)?.map((call) => localToolName(call.name)) ?? [name];
    const requestsDraft = batch.includes(DRAFT_TOOL_NAME);
    if (requestsDraft) {
      drafts.tryClear();
    }
    if (!turn.admits(toolUseId)) {
      return { overLimit: true };
    }
    if (batch.length === 1) {
      return undefined;
    }
    const message = requestsDraft
      ? MIXED_BATCH_MESSAGE
      : batch.includes(SKILL_TOOL_NAME)
        ? SKILL_BATCH_MESSAGE
        : undefined;
    if (message === undefined) {
      return undefined;
    }
    if (name !== HISTORY_TOOL_NAME) {
      history.tryRecord(name, input, message);
    }
    return { refuse: message };
  };
}
