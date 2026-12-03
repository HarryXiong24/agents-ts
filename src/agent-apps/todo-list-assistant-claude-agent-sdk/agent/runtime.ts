/**
 * Start Claude Code with this application's prompt, tools and model, and run
 * one console input at a time.
 *
 * There is no graph here. Claude Code owns the ReAct loop: it sends the
 * conversation to the model, executes requested tools, sends their results back
 * and repeats until the model answers. It also keeps the message history for the
 * whole chat. The application supplies options and reads the messages.
 */

import {
  query,
  type McpSdkServerConfigWithInstance,
  type Options,
  type Query,
  type SDKMessage,
  type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";

import { claudeHome, workspace, type AppConfig } from "../config/index.js";
import type { ModelBridge } from "./model.js";
import { SYSTEM_PROMPT } from "./prompts.js";
import { SERVER_NAME, toolNames } from "./tools/index.js";

/**
 * Environment for the Claude Code subprocess. In the TypeScript SDK, `env`
 * replaces the inherited environment, so it starts from process.env.
 */
export function claudeEnv(config: AppConfig, bridge: ModelBridge): Options["env"] {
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

/** Our prompt, our tools and the Groq model; nothing from a personal setup. */
export function buildOptions(
  config: AppConfig,
  bridge: ModelBridge,
  server: McpSdkServerConfigWithInstance,
): Options {
  return {
    // A plain string replaces Claude Code's default coding prompt entirely.
    systemPrompt: SYSTEM_PROMPT,
    model: config.model.model,
    cwd: workspace(config),
    // No built-in tools (Bash, Read, Edit ...); local tools come from mcpServers.
    tools: [],
    mcpServers: { [SERVER_NAME]: server },
    // Pre-approve the local tools so no permission prompt is needed.
    allowedTools: toolNames(),
    permissionMode: "default",
    // No user, project or local settings, CLAUDE.md files or .mcp.json.
    settingSources: [],
    strictMcpConfig: true,
    // The conversation lives only as long as this process.
    persistSession: false,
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
 * The prompt is an async iterable: each console input is pushed as one user
 * message, so Claude Code keeps the conversation history between inputs.
 */
export class ClaudeSession {
  private readonly inbox: SDKUserMessage[] = [];
  private wake: (() => void) | null = null;
  private closed = false;
  private readonly messages: Query;

  constructor(options: Options) {
    this.messages = query({ prompt: this.input(), options });
  }

  /** Yield user messages as the console provides them; end when closed. */
  private async *input(): AsyncGenerator<SDKUserMessage> {
    while (!this.closed) {
      const next = this.inbox.shift();
      if (next) {
        yield next;
      } else {
        await new Promise<void>((resolve) => (this.wake = resolve));
      }
    }
  }

  /** Send one input and read SDK messages until its result message. */
  async runTurn(text: string): Promise<string> {
    this.inbox.push({
      type: "user",
      message: { role: "user", content: text },
      parent_tool_use_id: null,
    });
    this.wake?.();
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
    this.closed = true;
    this.wake?.();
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
  if (message.subtype === "success" && !message.is_error) {
    return message.result;
  }
  throw new TurnFailed(`Claude Code turn ended with ${message.subtype}.`);
}
