/**
 * Start Claude Code with this application's prompt, tools and model, and run
 * one console input at a time.
 *
 * There is no graph here. Claude Code owns the ReAct loop: it sends the
 * conversation to the model, executes requested tools, sends their results back
 * and repeats until the model answers. It also keeps the message history and
 * saves it to a transcript file, so a later run can resume the conversation.
 * The application supplies options and reads the messages.
 */

import {
  query,
  type Options,
  type Query,
  type SDKMessage,
  type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";

import { claudeHome, plansDatabase, workspace, type AppConfig } from "../config/index.js";
import { AsyncQueue } from "../utils/async-queue.js";
import { sessionOptions, type Selection } from "./conversations.js";
import { plansContextHook } from "./hooks.js";
import type { ModelBridge } from "./model/index.js";
import { SYSTEM_PROMPT } from "./prompts.js";
import { SERVER_NAME, type ToolServer } from "./tools/index.js";

/**
 * Environment for the Claude Code subprocess. In the TypeScript SDK, `env`
 * replaces the inherited environment, so it starts from process.env.
 */
function claudeEnv(config: AppConfig, bridge: ModelBridge): Options["env"] {
  return {
    ...process.env,
    // Model traffic goes to the local Groq bridge with its per-run token.
    ANTHROPIC_BASE_URL: bridge.url,
    ANTHROPIC_API_KEY: bridge.token,
    ANTHROPIC_AUTH_TOKEN: undefined,
    // Background requests (titles, summaries) use the same Groq model.
    ANTHROPIC_DEFAULT_HAIKU_MODEL: config.model.model,
    CLAUDE_CODE_MAX_RETRIES: String(config.model.maxRetries),
    API_TIMEOUT_MS: String(config.model.timeoutMs),
    // No telemetry, update checks or Anthropic-only request features.
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: "1",
    DISABLE_PROMPT_CACHING: "1",
    // Claude Code's own files live under data/, never in ~/.claude.
    CLAUDE_CONFIG_DIR: claudeHome(config),
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    // A few local tools: send every schema up front instead of searching.
    ENABLE_TOOL_SEARCH: "false",
    CLAUDE_AGENT_SDK_CLIENT_APP: "todo-list-assistant-claude-agent-sdk",
  };
}

/**
 * Our prompt, our tools and the Groq model for the selected conversation;
 * nothing from a personal setup.
 */
export function buildOptions(
  config: AppConfig,
  bridge: ModelBridge,
  toolServer: ToolServer,
  conversation: Selection,
): Options {
  return {
    // A plain string replaces Claude Code's default coding prompt entirely.
    systemPrompt: SYSTEM_PROMPT,
    model: config.model.model,
    cwd: workspace(config),
    // No built-in tools (Bash, Read, Edit ...); local tools come from mcpServers.
    tools: [],
    mcpServers: { [SERVER_NAME]: toolServer.server },
    // Pre-approve the local tools so no permission prompt is needed.
    allowedTools: toolServer.names,
    // Each input arrives with the saved study plans read from the database just then.
    hooks: { UserPromptSubmit: [plansContextHook(plansDatabase(config))] },
    permissionMode: "default",
    // No user, project or local settings, CLAUDE.md files or .mcp.json.
    settingSources: [],
    strictMcpConfig: true,
    // Save the transcript under CLAUDE_CONFIG_DIR: start this conversation or resume it.
    ...sessionOptions(conversation),
    env: claudeEnv(config, bridge),
  };
}

/** The input ended without a successful result. */
export class TurnFailed extends Error {
  override name = "TurnFailed";
}

/**
 * One long-lived Claude Code process for the whole chat.
 *
 * The prompt is a queue of user messages. Claude Code reads one message at a
 * time and waits while the queue is empty, so the same process keeps the
 * conversation history between inputs.
 */
export class ClaudeSession {
  /** Console inputs on their way to Claude Code (the input stream). */
  private readonly inbox = new AsyncQueue<SDKUserMessage>();
  /** Everything Claude Code sends back (the output stream). */
  private readonly messages: Query;

  constructor(options: Options) {
    this.messages = query({ prompt: this.inbox, options });
  }

  /** Send one input and read SDK messages until its result message. */
  async runTurn(text: string): Promise<string> {
    this.inbox.push({
      type: "user",
      message: { role: "user", content: text },
      parent_tool_use_id: null,
    });
    // next() rather than for await: leaving a for await loop would end the
    // query and its process, and the next input needs the same stream.
    for (;;) {
      const { value, done } = await this.messages.next();
      if (done) {
        throw new TurnFailed("Claude Code closed the stream before a result.");
      }
      const reply = resultText(value);
      if (reply !== undefined) {
        return reply;
      }
    }
  }

  /**
   * End the input stream and wait for Claude Code to exit, so it can flush its
   * files. Only a process that does not exit in time is stopped.
   */
  async close(graceMs = 5_000): Promise<void> {
    // Ending the queue ends the prompt, so the SDK closes Claude Code's input.
    this.inbox.end();
    const drained = (async () => {
      while (!(await this.messages.next()).done) {
        // Discard messages that arrive after the last input.
      }
    })();
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), graceMs);
    });
    try {
      if ((await Promise.race([drained.then(() => "done" as const), timedOut])) === "timeout") {
        this.messages.close();
      }
    } catch {
      // A failed stream has already ended the process.
    } finally {
      clearTimeout(timer);
    }
  }
}

/** The reply carried by a result message; undefined for every other message. */
function resultText(message: SDKMessage): string | undefined {
  if (message.type !== "result") {
    return undefined;
  }
  if (message.subtype === "success") {
    if (!message.is_error) {
      return message.result;
    }
    // A failed model request ends the turn with "success" and is_error: the
    // result text is Claude Code's error message, such as "API Error: 400 ...".
    throw new TurnFailed(message.result);
  }
  throw new TurnFailed(`Claude Code turn ended with ${message.subtype}.`);
}
