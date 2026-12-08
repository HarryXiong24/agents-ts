/**
 * The state of the current turn that the application owns: the tool-call
 * allowance and a stop that a tool requested.
 *
 * Claude Code limits model calls per input by itself (`maxTurns`); it has no
 * limit on tool calls. Python counts both per turn in its graph State; here
 * one object is shared by the permission step, the tool wrapper, the
 * UserPromptSubmit hook that starts each turn and the console.
 */

import type { ToolBatches } from "./tool-batches.js";

/** What the model reads for each call of a batch over the tool-call limit. */
export const TOOL_LIMIT_MESSAGE =
  "Not executed: this batch exceeds the turn's tool-call limit. Continue only after a new user request.";

/** A turn a tool ended on purpose: the console's reply, and whether the chat ends too. */
export interface TurnStop {
  readonly message: string;
  readonly endsChat: boolean;
}

export class TurnControl {
  /** Tool calls admitted in this turn. */
  private used = 0;
  /** Call ID -> whether its batch was admitted; one decision per batch. */
  private readonly verdicts = new Map<string, boolean>();
  private stopped: TurnStop | undefined;

  constructor(
    private readonly batches: ToolBatches,
    /** The most tool calls one turn may run. */
    readonly maxToolCalls: number,
  ) {}

  /** A new input: a new allowance and no stop. Resumed messages are not a new turn. */
  startTurn(): void {
    this.used = 0;
    this.verdicts.clear();
    this.stopped = undefined;
  }

  /**
   * Admit or refuse the whole batch of this call, the first time any of its
   * calls is asked about: either every call of a batch runs or none does. An
   * admitted batch uses one place per call, whatever its calls then do.
   */
  admits(toolUseId: string): boolean {
    const known = this.verdicts.get(toolUseId);
    if (known !== undefined) {
      return known;
    }
    const ids = this.batches.batchOf(toolUseId)?.map((call) => call.id) ?? [toolUseId];
    const admitted = this.used + ids.length <= this.maxToolCalls;
    if (admitted) {
      this.used += ids.length;
    } else {
      this.stop({
        message:
          `This batch exceeds the remaining tool-call budget (${this.used}/${this.maxToolCalls} used; ` +
          `${ids.length} requested). No tools in this batch were executed. ` +
          "Earlier completed work was kept. Send a new message to continue.",
        endsChat: false,
      });
    }
    for (const id of ids) {
      this.verdicts.set(id, admitted);
    }
    return admitted;
  }

  /** End the turn with this message instead of the reply; the first stop wins. */
  stop(stop: TurnStop): void {
    this.stopped ??= stop;
  }

  /** The stop recorded in the current turn, if any; it stays until takeStop(). */
  get pendingStop(): TurnStop | undefined {
    return this.stopped;
  }

  /** The stop of the turn that just ended, if any; it is cleared. */
  takeStop(): TurnStop | undefined {
    const stopped = this.stopped;
    this.stopped = undefined;
    return stopped;
  }
}
