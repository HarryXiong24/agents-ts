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

import {
  TURN_LIMITS,
  claudeHome,
  todosDatabase,
  workspace,
  type AppConfig,
} from "../config/index.js";
import { AsyncQueue } from "../utils/async-queue.js";
import type { ActiveSkills } from "./active-skills.js";
import { approvalCallback, type AskHuman, type BatchRules } from "./approval.js";
import { sessionOptions, type Selection } from "./conversations.js";
import type { TodoDrafts } from "./drafts.js";
import { skillHooks, todosContextHook, toolHistoryHooks } from "./hooks.js";
import { claudeMcpServers, startMcpServers, type ExternalCalls } from "./mcp.js";
import type { ModelBridge } from "./model/index.js";
import { SKILLS_PROMPT, SYSTEM_PROMPT } from "./prompts.js";
import { SKILL_TOOL_NAME, type SkillPlugin } from "./skills.js";
import type { CompactInfo } from "./summaries.js";

import type { ToolHistory } from "./tool-history.js";
import { SERVER_NAME, type ToolServer } from "./tools/index.js";
import type { TurnControl } from "./turn-control.js";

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

/** What the options connect besides the model: the tools, their records and the human. */
export interface Services {
  readonly toolServer: ToolServer;
  /** The selected conversation's tool history, written by hooks and the approval step. */
  readonly history: ToolHistory;
  /** The console's approval prompt for protected tool calls. */
  readonly askHuman: AskHuman;
  /** The selected conversation's latest draft, shown with each input. */
  readonly drafts: TodoDrafts;
  /** The batch rules before approval: the tool-call limit and a draft request alone. */
  readonly rules: BatchRules;
  /** The external MCP servers' approval policies and the console lines of their calls. */
  readonly external: ExternalCalls;
  /** The skills plugin and the conversation's active skills; absent without skills. */
  readonly skills?: { readonly plugin: SkillPlugin; readonly active: ActiveSkills };
}

/** Join hook lists event by event, so one set of hooks never replaces another. */
function joinHooks(...sets: Options["hooks"][]): NonNullable<Options["hooks"]> {
  const joined: NonNullable<Options["hooks"]> = {};
  for (const set of sets) {
    for (const [event, matchers] of Object.entries(set ?? {}) as [
      keyof NonNullable<Options["hooks"]>,
      NonNullable<Options["hooks"]>[keyof NonNullable<Options["hooks"]>],
    ][]) {
      joined[event] = [...(joined[event] ?? []), ...(matchers ?? [])];
    }
  }
  return joined;
}

/**
 * Our prompt, our tools and the Groq model for the selected conversation;
 * nothing from a personal setup.
 */
export function buildOptions(
  config: AppConfig,
  bridge: ModelBridge,
  conversation: Selection,
  { toolServer, history, askHuman, drafts, rules, external, skills }: Services,
): Options {
  const withSkills = skills !== undefined && skills.plugin.names.length > 0;
  return {
    // A plain string replaces Claude Code's default coding prompt entirely.
    systemPrompt: withSkills ? `${SYSTEM_PROMPT}\n\n${SKILLS_PROMPT}` : SYSTEM_PROMPT,
    model: config.model.model,
    cwd: workspace(config),
    // No built-in tools (Bash, Read, Edit ...) except Skill when there are
    // skills; the other tools come from mcpServers: the local ones in process,
    // and the external servers of mcp.json, which Claude Code starts, connects
    // to and calls itself.
    tools: withSkills ? [SKILL_TOOL_NAME] : [],
    // The checked skills reach Claude Code as one local plugin, and only they
    // are enabled: Claude Code's bundled skills stay hidden and are refused.
    ...(withSkills ? { plugins: [skills.plugin.plugin], skills: skills.plugin.names } : {}),
    mcpServers: { [SERVER_NAME]: toolServer.server, ...claudeMcpServers(config.mcp) },
    // Nothing is pre-approved, so Claude Code asks canUseTool about every call:
    // it allows unprotected calls and asks the human about the protected ones.
    allowedTools: [],
    canUseTool: approvalCallback(askHuman, history, rules, external),
    // Claude Code stops an input after this many model requests, with an
    // error_max_turns result; the tools of the last request still run.
    maxTurns: TURN_LIMITS.maxModelCalls,
    hooks: joinHooks(
      // Each input arrives with the saved todos and the latest draft, read just then.
      { UserPromptSubmit: [todosContextHook(todosDatabase(config), drafts)] },
      // Every executed tool call is recorded in this conversation's history.
      toolHistoryHooks(history, external),
      // Skill loads go through the permission step and make a skill active.
      withSkills ? skillHooks(skills.active) : {},
    ),
    permissionMode: "default",
    // No user, project or local settings, CLAUDE.md files or .mcp.json:
    // strictMcpConfig keeps the servers to the ones above.
    settingSources: [],
    strictMcpConfig: true,
    // Save the transcript under CLAUDE_CONFIG_DIR: start this conversation or resume it.
    ...sessionOptions(conversation),
    env: claudeEnv(config, bridge),
  };
}

/**
 * Options for the separate draft query (agent/draft.ts): the same model,
 * bridge and isolation, but no tools of ours, no hooks and no transcript.
 */
export function draftOptions(config: AppConfig, bridge: ModelBridge): Options {
  return {
    model: config.model.model,
    cwd: workspace(config),
    tools: [],
    mcpServers: {},
    permissionMode: "default",
    settingSources: [],
    strictMcpConfig: true,
    // One request, not a conversation: nothing is saved or resumed.
    persistSession: false,
    env: {
      ...claudeEnv(config, bridge),
      // Without this, Claude Code asks the model again after an output that
      // does not match the schema. Python makes no repair retry, so neither does this.
      MAX_STRUCTURED_OUTPUT_RETRIES: "0",
    },
  };
}

/** The input ended without a successful result. */
export class TurnFailed extends Error {
  override name = "TurnFailed";

  constructor(
    message: string,
    /** The HTTP status of a failed model request, when that is why. */
    readonly apiStatus?: number,
  ) {
    super(message);
  }
}

/** A tool stopped the turn and the chat, such as on a database failure. */
export class TurnStopped extends Error {
  override name = "TurnStopped";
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

  /** The reply when an input reaches the model-call limit, as in Python. */
  private readonly limitReply: string;

  /** `turn`, when given, is reset for each input and asked for a stop after it. */
  constructor(
    options: Options,
    private readonly turn?: TurnControl,
  ) {
    this.messages = query({ prompt: this.inbox, options });
    this.limitReply =
      `This turn reached the model-call limit (${options.maxTurns ?? "unset"}). ` +
      "Completed tool results and saved todos were kept. Send a new message to continue.";
  }

  /**
   * Send one input and read SDK messages until its result message.
   *
   * A stop a tool recorded replaces the reply: the tool-call limit's message is
   * the reply, and a stop that ends the chat is thrown as TurnStopped.
   */
  async runTurn(text: string): Promise<string> {
    this.turn?.startTurn();
    let reply = "";
    // A turn a stop interrupted (an external call over the tool-call limit)
    // ends without a result; its stop message is the reply instead.
    let failure: TurnFailed | undefined;
    try {
      reply = await this.exchange(text, () => {});
    } catch (error) {
      if (error instanceof MaxTurns) {
        reply = this.limitReply;
      } else if (error instanceof TurnFailed) {
        failure = error;
      } else {
        throw error;
      }
    }
    const stop = this.turn?.takeStop();
    if (failure !== undefined && stop === undefined) {
      throw failure;
    }
    if (stop?.endsChat) {
      throw new TurnStopped(stop.message);
    }
    return stop?.message ?? reply;
  }

  /**
   * Check the external MCP servers Claude Code is connecting to, before the
   * first input, and hide tools outside their allowlists (agent/mcp.ts).
   * Returns the external tool names the model sees.
   */
  async startMcpServers(config: AppConfig): Promise<string[]> {
    return startMcpServers(this.messages, config.mcp);
  }

  /**
   * Replace the older conversation with a summary, using Claude Code's built-in
   * `/compact` command. The text after the command is added to Claude Code's
   * own summary prompt. The command is not sent to the model as a question:
   * Claude Code runs it, asks the model for the summary, rewrites its history
   * and the saved transcript, and reports a compact_boundary message.
   */
  async compact(instructions: string): Promise<CompactInfo> {
    let info: CompactInfo | undefined;
    let failure: string | undefined;
    await this.exchange(`/compact ${instructions}`, (message) => {
      if (message.type !== "system") {
        return;
      }
      if (message.subtype === "compact_boundary") {
        info = {
          preTokens: message.compact_metadata.pre_tokens,
          postTokens: message.compact_metadata.post_tokens,
        };
      } else if (message.subtype === "status" && message.compact_result === "failed") {
        failure = message.compact_error ?? "unknown error";
      }
    });
    if (failure !== undefined) {
      throw new TurnFailed(`The conversation summary failed: ${failure}`);
    }
    if (info === undefined) {
      throw new TurnFailed("Claude Code did not summarize the conversation.");
    }
    return info;
  }

  /** Push one user message and read SDK messages until its result message. */
  private async exchange(text: string, observe: (message: SDKMessage) => void): Promise<string> {
    this.inbox.push({
      type: "user",
      message: { role: "user", content: text },
      parent_tool_use_id: null,
    });
    // The text of the latest tool result: the reply when a tool ended the turn.
    let toolText: string | undefined;
    // next() rather than for await: leaving a for await loop would end the
    // query and its process, and the next input needs the same stream.
    for (;;) {
      const { value, done } = await this.messages.next();
      if (done) {
        throw new TurnFailed("Claude Code closed the stream before a result.");
      }
      observe(value);
      toolText = toolResultText(value) ?? toolText;
      const reply = resultText(value, toolText);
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

/** The text of a tool result Claude Code reports back; undefined for other messages. */
function toolResultText(message: SDKMessage): string | undefined {
  if (message.type !== "user" || !Array.isArray(message.message.content)) {
    return undefined;
  }
  const result = message.message.content.findLast((block) => block.type === "tool_result");
  if (result?.type !== "tool_result") {
    return undefined;
  }
  const content = result.content;
  if (typeof content === "string") {
    return content;
  }
  return (content ?? []).map((block) => (block.type === "text" ? block.text : "")).join("\n");
}

/**
 * The reply carried by a result message; undefined for every other message.
 * When a tool ended the turn (generate_todo_draft), no model message follows
 * its result: the turn stops at "tool_use" and the tool's text is the reply.
 */
function resultText(message: SDKMessage, toolText: string | undefined): string | undefined {
  if (message.type !== "result") {
    return undefined;
  }
  if (message.subtype === "success") {
    if (!message.is_error) {
      return message.stop_reason === "tool_use" && toolText !== undefined
        ? toolText
        : message.result;
    }
    // A failed model request ends the turn with "success" and is_error: the
    // result text is Claude Code's error message, such as "API Error: 400 ...".
    throw new TurnFailed(message.result, message.api_error_status ?? undefined);
  }
  if (message.subtype === "error_max_turns") {
    throw new MaxTurns();
  }
  throw new TurnFailed(`Claude Code turn ended with ${message.subtype}.`);
}

/** The input reached maxTurns; runTurn replies with the limit message. */
class MaxTurns extends Error {
  override name = "MaxTurns";
}
