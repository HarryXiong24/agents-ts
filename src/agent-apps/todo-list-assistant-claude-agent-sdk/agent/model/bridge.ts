/** The loopback HTTP server that Claude Code uses as its ANTHROPIC_BASE_URL. */

import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import type { ModelConfig } from "../../config/index.js";
import { toServerSentEvents } from "./sse.js";
import { toAnthropicMessage, toChatCompletion } from "./translate.js";
import type { AnthropicRequest, ChatCompletion } from "./types.js";

/** Told about the tool calls of each model reply before Claude Code receives it. */
export type ToolCallObserver = (calls: readonly { id: string; name: string }[]) => void;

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

/**
 * Start the bridge on a free loopback port. `onToolCalls` sees every reply that
 * requests tools, before Claude Code does (see agent/tool-batches.ts).
 */
export async function startModelBridge(
  settings: ModelConfig,
  onToolCalls: ToolCallObserver = () => {},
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
    const calls = message.content.flatMap((block) =>
      block.type === "tool_use" ? [{ id: block.id, name: block.name }] : [],
    );
    if (calls.length > 0) {
      onToolCalls(calls);
    }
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
      // A timeout (504) or network failure (502) reaching Groq; Claude Code
      // sees an API error, retries it like a server error, and the console
      // explains it by its status.
      if (!response.headersSent) {
        const timedOut = (error as Error).name === "TimeoutError";
        sendJson(response, timedOut ? 504 : 502, {
          type: "error",
          error: {
            type: "api_error",
            message: timedOut
              ? `Groq request timed out after ${settings.timeoutMs} ms.`
              : `Groq request failed: ${(error as Error).message}`,
          },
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
