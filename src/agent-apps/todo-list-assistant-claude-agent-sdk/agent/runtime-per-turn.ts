/**
 * Reference only: nothing imports this file. main.ts uses ClaudeSession from
 * runtime.ts.
 *
 * The simpler alternative to ClaudeSession: every console input starts its own
 * Claude Code process with `query({ prompt: text })`. That process answers one
 * input and exits. From the second input on, `resume` points it at the session
 * saved by the previous process, so the conversation continues.
 *
 * Compared with ClaudeSession:
 * - no queue and no close(): the prompt is a plain string, and each process
 *   ends by itself after its result;
 * - for await is fine here, because leaving the loop only ends this one turn;
 * - each input pays for one Claude Code start (about a second);
 * - the session must be saved to disk (persistSession: true, in this app's
 *   data/todo_claude_home), or the next process has nothing to resume; buildOptions
 *   already does that for the selected conversation.
 */

import { query, type Options } from "@anthropic-ai/claude-agent-sdk";

import { TurnFailed } from "./runtime.js";

export class PerTurnSession {
  /** Set by the first result; later turns resume this session. */
  private sessionId: string | undefined;

  constructor(private readonly options: Options) {}

  async runTurn(text: string): Promise<string> {
    // From the second input on, resume the saved session instead of creating it:
    // sessionId and title only name a new session and cannot go with resume.
    const options: Options = this.sessionId
      ? { ...this.options, sessionId: undefined, title: undefined, resume: this.sessionId }
      : this.options;
    for await (const message of query({ prompt: text, options })) {
      if (message.type !== "result") {
        continue;
      }
      this.sessionId = message.session_id;
      if (message.subtype === "success") {
        if (!message.is_error) {
          return message.result;
        }
        throw new TurnFailed(message.result);
      }
      throw new TurnFailed(`Claude Code turn ended with ${message.subtype}.`);
    }
    throw new TurnFailed("Claude Code closed the stream before a result.");
  }

  /** Nothing to close: each turn's process has already exited. */
  close(): Promise<void> {
    return Promise.resolve();
  }
}
