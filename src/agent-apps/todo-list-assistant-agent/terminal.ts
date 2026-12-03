/** Line input for the console: one readline interface shared by every prompt. */

import { createInterface, type Interface } from "node:readline";

/** Ctrl+D, Ctrl+C at a prompt, or a closed input stream ends the conversation. */
export class InputClosedError extends Error {
  override name = "InputClosedError";
}

/** The console reads lines through this interface; tests supply scripted answers. */
export interface Terminal {
  /** Print a prompt and return one line, or throw InputClosedError. */
  ask(prompt: string): Promise<string>;
  close(): void;
}

/**
 * Readline edits whole Unicode characters and keeps its own line history, which
 * is separate from the graph's persisted conversation state. Lines are read
 * through readline's async iterator, which buffers input that arrives before
 * the next prompt (for example, piped answers), so no line is lost.
 */
export class ReadlineTerminal implements Terminal {
  private readonly rl: Interface;
  private readonly lines: AsyncIterator<string>;
  private cancel: ((error: InputClosedError) => void) | null = null;

  constructor(
    input: NodeJS.ReadableStream = process.stdin,
    output: NodeJS.WritableStream = process.stdout,
  ) {
    this.rl = createInterface({ input, output, historySize: 100 });
    this.lines = this.rl[Symbol.asyncIterator]();
    // Ctrl+C at a prompt behaves like Ctrl+D: leave the chat loop cleanly.
    this.rl.on("SIGINT", () => {
      this.cancel?.(new InputClosedError("Interrupted."));
    });
  }

  async ask(prompt: string): Promise<string> {
    this.rl.setPrompt(prompt);
    this.rl.prompt();
    const cancelled = new Promise<never>((_resolve, reject) => {
      this.cancel = reject;
    });
    try {
      const next = await Promise.race([this.lines.next(), cancelled]);
      if (next.done) {
        throw new InputClosedError("Input is closed.");
      }
      return next.value;
    } finally {
      this.cancel = null;
    }
  }

  close(): void {
    this.rl.close();
  }
}
