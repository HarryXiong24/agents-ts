/** Compose the Groq bridge, the local tools, the Claude Code session and the console. */

import { startModelBridge } from "./agent/model.js";
import { ClaudeSession, buildOptions } from "./agent/runtime.js";
import { createToolServer } from "./agent/tools/index.js";
import { loadConfig, prepareDirectories } from "./config/index.js";
import { chat } from "./console.js";
import { InputClosedError, ReadlineTerminal, type Terminal } from "./terminal.js";

export async function main(terminal: Terminal = new ReadlineTerminal()): Promise<void> {
  let settings;
  try {
    settings = loadConfig();
  } catch (error) {
    console.error(`Startup failed: ${(error as Error).message}`);
    process.exitCode = 1;
    terminal.close();
    return;
  }
  prepareDirectories(settings);
  // The bridge must be listening before Claude Code sends its first request.
  const bridge = await startModelBridge(settings.model);
  const session = new ClaudeSession(buildOptions(settings, bridge, createToolServer()));
  try {
    await chat(session, terminal);
  } catch (error) {
    if (!(error instanceof InputClosedError)) {
      throw error;
    }
    console.log();
  } finally {
    await session.close();
    await bridge.close();
    terminal.close();
    console.log("Assistant: Goodbye!");
  }
}

// Run only when started directly, not when a test imports this module.
if (import.meta.filename === process.argv[1]) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
