/**
 * Connect Claude Code to a Groq model through a local Anthropic-to-OpenAI bridge.
 *
 * Claude Code only speaks the Anthropic Messages API (`POST /v1/messages`), and
 * Groq offers an OpenAI-compatible Chat Completions API. This module starts a
 * loopback HTTP server that Claude Code uses as its ANTHROPIC_BASE_URL. Each
 * Messages request is translated to one Groq chat completion, and the answer is
 * translated back into an Anthropic message (streamed as SSE when requested).
 *
 * The Groq key stays in this process. Claude Code receives a random per-run
 * token that is valid only for this bridge.
 */

import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import type { ModelConfig } from "../config/index.js";

// ---------------------------------------------------------------------------
// Anthropic Messages API shapes (only the fields the bridge reads or writes)
// ---------------------------------------------------------------------------

type AnthropicBlock =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | {
      type: "tool_result";
      tool_use_id: string;
      content?: string | { type: string; text?: string }[];
      is_error?: boolean;
    }
  | { type: string; [key: string]: unknown };

export interface AnthropicRequest {
  model: string;
  system?: string | { type: string; text?: string }[];
  messages: { role: "user" | "assistant"; content: string | AnthropicBlock[] }[];
  tools?: { name: string; description?: string; input_schema?: unknown }[];
  tool_choice?: { type: "auto" | "any" | "tool" | "none"; name?: string };
  max_tokens?: number;
  stop_sequences?: string[];
  stream?: boolean;
}

export interface AnthropicMessage {
  id: string;
  type: "message";
  role: "assistant";
  model: string;
  content: (
    { type: "text"; text: string } | { type: "tool_use"; id: string; name: string; input: unknown }
  )[];
  stop_reason: "end_turn" | "tool_use" | "max_tokens" | "stop_sequence";
  stop_sequence: null;
  usage: { input_tokens: number; output_tokens: number };
}

// ---------------------------------------------------------------------------
// OpenAI-compatible Chat Completions shapes (Groq)
// ---------------------------------------------------------------------------

type ChatMessage =
  | { role: "system" | "user"; content: string }
  | {
      role: "assistant";
      content: string | null;
      tool_calls?: {
        id: string;
        type: "function";
        function: { name: string; arguments: string };
      }[];
    }
  | { role: "tool"; tool_call_id: string; content: string };

export interface ChatCompletionRequest {
  model: string;
  messages: ChatMessage[];
  tools?: {
    type: "function";
    function: { name: string; description?: string; parameters: unknown };
  }[];
  tool_choice?: "auto" | "required" | "none" | { type: "function"; function: { name: string } };
  temperature: number;
  max_completion_tokens?: number;
  stop?: string[];
}

export interface ChatCompletion {
  id: string;
  choices: {
    finish_reason: string | null;
    message: {
      content: string | null;
      tool_calls?: { id: string; function: { name: string; arguments: string } }[];
    };
  }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

// ---------------------------------------------------------------------------
// Translation
// ---------------------------------------------------------------------------

/** Text of a string or a list of text blocks; other block types are named. */
function blockText(content: string | { type: string; text?: string }[] | undefined): string {
  if (content === undefined) {
    return "";
  }
  if (typeof content === "string") {
    return content;
  }
  return content
    .map((block) => (block.type === "text" ? (block.text ?? "") : `[${block.type} omitted]`))
    .join("\n");
}

/** Anthropic Messages request -> one Groq chat completion request. */
export function toChatCompletion(
  request: AnthropicRequest,
  settings: Pick<ModelConfig, "temperature">,
): ChatCompletionRequest {
  const messages: ChatMessage[] = [];
  // Claude Code sends the system prompt as text blocks; Groq takes one message.
  const system = blockText(request.system);
  if (system) {
    messages.push({ role: "system", content: system });
  }
  for (const message of request.messages) {
    const blocks: AnthropicBlock[] =
      typeof message.content === "string"
        ? [{ type: "text", text: message.content }]
        : message.content;
    if (message.role === "assistant") {
      const text = blocks
        .filter((block): block is { type: "text"; text: string } => block.type === "text")
        .map((block) => block.text)
        .join("");
      const calls = blocks
        .filter(
          (block): block is { type: "tool_use"; id: string; name: string; input: unknown } =>
            block.type === "tool_use",
        )
        .map((block) => ({
          id: block.id,
          type: "function" as const,
          function: { name: block.name, arguments: JSON.stringify(block.input ?? {}) },
        }));
      // Thinking blocks are Anthropic-only and are not sent to Groq.
      messages.push({
        role: "assistant",
        content: text || null,
        ...(calls.length > 0 ? { tool_calls: calls } : {}),
      });
      continue;
    }
    // A user turn may carry tool results; each becomes its own "tool" message,
    // which must directly follow the assistant message that requested it.
    const texts: string[] = [];
    for (const block of blocks) {
      if (block.type === "tool_result") {
        const result = block as Extract<AnthropicBlock, { type: "tool_result" }>;
        const text = blockText(result.content);
        messages.push({
          role: "tool",
          tool_call_id: result.tool_use_id,
          content: result.is_error ? `Error: ${text}` : text,
        });
      } else if (block.type === "text") {
        texts.push((block as { text: string }).text);
      } else {
        texts.push(`[${block.type} omitted]`);
      }
    }
    if (texts.length > 0) {
      messages.push({ role: "user", content: texts.join("\n") });
    }
  }

  const result: ChatCompletionRequest = {
    model: request.model,
    messages,
    temperature: settings.temperature,
  };
  if (request.tools && request.tools.length > 0) {
    result.tools = request.tools.map((item) => ({
      type: "function",
      function: {
        name: item.name,
        ...(item.description ? { description: item.description } : {}),
        parameters: item.input_schema ?? { type: "object", properties: {} },
      },
    }));
    const choice = request.tool_choice;
    if (choice?.type === "any") {
      result.tool_choice = "required";
    } else if (choice?.type === "none") {
      result.tool_choice = "none";
    } else if (choice?.type === "tool" && choice.name) {
      result.tool_choice = { type: "function", function: { name: choice.name } };
    } else {
      result.tool_choice = "auto";
    }
  }
  if (request.max_tokens !== undefined) {
    result.max_completion_tokens = request.max_tokens;
  }
  if (request.stop_sequences && request.stop_sequences.length > 0) {
    result.stop = request.stop_sequences;
  }
  return result;
}

const STOP_REASONS: Record<string, AnthropicMessage["stop_reason"]> = {
  stop: "end_turn",
  tool_calls: "tool_use",
  length: "max_tokens",
};

/** Groq chat completion -> one Anthropic assistant message. */
export function toAnthropicMessage(completion: ChatCompletion, model: string): AnthropicMessage {
  const choice = completion.choices[0];
  const content: AnthropicMessage["content"] = [];
  if (choice?.message.content) {
    content.push({ type: "text", text: choice.message.content });
  }
  for (const call of choice?.message.tool_calls ?? []) {
    let input: unknown;
    try {
      input = JSON.parse(call.function.arguments || "{}");
    } catch {
      // Claude Code validates arguments; an empty object fails visibly there.
      input = {};
    }
    content.push({ type: "tool_use", id: call.id, name: call.function.name, input });
  }
  const hasCalls = content.some((block) => block.type === "tool_use");
  return {
    id: `msg_${completion.id}`,
    type: "message",
    role: "assistant",
    model,
    content,
    stop_reason: hasCalls
      ? "tool_use"
      : (STOP_REASONS[choice?.finish_reason ?? "stop"] ?? "end_turn"),
    stop_sequence: null,
    usage: {
      input_tokens: completion.usage?.prompt_tokens ?? 0,
      output_tokens: completion.usage?.completion_tokens ?? 0,
    },
  };
}

/** The complete SSE event sequence Claude Code expects for one message. */
export function toServerSentEvents(message: AnthropicMessage): string {
  const events: [string, unknown][] = [
    [
      "message_start",
      {
        type: "message_start",
        message: {
          ...message,
          content: [],
          stop_reason: null,
          usage: { ...message.usage, output_tokens: 0 },
        },
      },
    ],
  ];
  message.content.forEach((block, index) => {
    const start = block.type === "text" ? { type: "text", text: "" } : { ...block, input: {} };
    const delta =
      block.type === "text"
        ? { type: "text_delta", text: block.text }
        : { type: "input_json_delta", partial_json: JSON.stringify(block.input) };
    events.push(
      ["content_block_start", { type: "content_block_start", index, content_block: start }],
      ["content_block_delta", { type: "content_block_delta", index, delta }],
      ["content_block_stop", { type: "content_block_stop", index }],
    );
  });
  events.push(
    [
      "message_delta",
      {
        type: "message_delta",
        delta: { stop_reason: message.stop_reason, stop_sequence: null },
        usage: { output_tokens: message.usage.output_tokens },
      },
    ],
    ["message_stop", { type: "message_stop" }],
  );
  return events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join("");
}

/** Anthropic error types for upstream HTTP statuses; Claude Code retries on some. */
function errorType(status: number): string {
  if (status === 401) return "authentication_error";
  if (status === 403) return "permission_error";
  if (status === 404) return "not_found_error";
  if (status === 413) return "request_too_large";
  if (status === 429) return "rate_limit_error";
  if (status >= 500) return "api_error";
  return "invalid_request_error";
}

// ---------------------------------------------------------------------------
// The bridge server
// ---------------------------------------------------------------------------

export interface ModelBridge {
  /** ANTHROPIC_BASE_URL for Claude Code. */
  readonly url: string;
  /** ANTHROPIC_API_KEY for Claude Code: valid only for this bridge. */
  readonly token: string;
  close(): Promise<void>;
}

function sendJson(response: ServerResponse, status: number, data: unknown, headers = {}): void {
  response.writeHead(status, { "Content-Type": "application/json", ...headers });
  response.end(JSON.stringify(data));
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

/** Start the bridge on a free loopback port. */
export async function startModelBridge(
  settings: ModelConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<ModelBridge> {
  const token = randomBytes(24).toString("hex");
  const endpoint = `${settings.baseUrl}/openai/v1/chat/completions`;

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", "http://localhost");
    const authorized =
      request.headers["x-api-key"] === token || request.headers.authorization === `Bearer ${token}`;
    if (!authorized) {
      sendJson(response, 401, {
        type: "error",
        error: { type: "authentication_error", message: "Unknown bridge token." },
      });
      return;
    }
    // Only Messages is served. count_tokens and model listing are optional for
    // Claude Code: on 404 it estimates context size and uses built-in model names.
    if (request.method !== "POST" || url.pathname !== "/v1/messages") {
      sendJson(response, 404, {
        type: "error",
        error: { type: "not_found_error", message: `${url.pathname} is not served.` },
      });
      return;
    }
    const body = JSON.parse(await readBody(request)) as AnthropicRequest;
    const upstream = await fetchImpl(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${settings.apiKey}` },
      body: JSON.stringify(toChatCompletion(body, settings)),
      signal: AbortSignal.timeout(settings.timeoutMs),
    });
    if (!upstream.ok) {
      // Keep Groq's wording and Retry-After so Claude Code's retry logic sees them.
      const detail = await upstream.text();
      let message = detail;
      try {
        message = (JSON.parse(detail) as { error?: { message?: string } }).error?.message ?? detail;
      } catch {
        // Not JSON; keep the raw text.
      }
      const retryAfter = upstream.headers.get("retry-after");
      sendJson(
        response,
        upstream.status,
        { type: "error", error: { type: errorType(upstream.status), message } },
        retryAfter ? { "retry-after": retryAfter } : {},
      );
      return;
    }
    const message = toAnthropicMessage((await upstream.json()) as ChatCompletion, body.model);
    if (body.stream) {
      // Groq is called without streaming, so the whole answer is sent at once as
      // the complete Anthropic event sequence.
      response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      response.end(toServerSentEvents(message));
    } else {
      sendJson(response, 200, message);
    }
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      // A timeout or network failure reaching Groq; Claude Code sees an API error.
      if (!response.headersSent) {
        sendJson(response, 502, {
          type: "error",
          error: { type: "api_error", message: `Groq request failed: ${(error as Error).message}` },
        });
      } else {
        response.end();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    token,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
