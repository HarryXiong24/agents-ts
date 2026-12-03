/**
 * A loopback stand-in for Groq's OpenAI-compatible Chat Completions API.
 *
 * The model bridge is pointed here through GROQ_BASE_URL, so no request reaches
 * Groq and no real key is needed.
 */

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import type { ChatCompletion, ChatCompletionRequest } from "../agent/model.js";

/** Decide the next reply: a tool call, plain text, or an HTTP error. */
export type Reply =
  | { text: string }
  | { call: { name: string; arguments: Record<string, unknown> } }
  | { status: number; message: string; retryAfter?: string };

export interface MockGroq {
  readonly baseUrl: string;
  readonly requests: { body: ChatCompletionRequest; authorization: string | undefined }[];
  close(): Promise<void>;
}

export async function startMockGroq(
  script: (body: ChatCompletionRequest) => Reply,
): Promise<MockGroq> {
  const requests: MockGroq["requests"] = [];
  let counter = 0;
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      if (request.method !== "POST" || request.url !== "/openai/v1/chat/completions") {
        response.writeHead(404).end();
        return;
      }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as ChatCompletionRequest;
      requests.push({ body, authorization: request.headers.authorization });
      const reply = script(body);
      if ("status" in reply) {
        response.writeHead(reply.status, {
          "Content-Type": "application/json",
          ...(reply.retryAfter ? { "retry-after": reply.retryAfter } : {}),
        });
        response.end(JSON.stringify({ error: { message: reply.message } }));
        return;
      }
      counter += 1;
      const completion: ChatCompletion = {
        id: `chatcmpl-${counter}`,
        choices: [
          "text" in reply
            ? { finish_reason: "stop", message: { content: reply.text } }
            : {
                finish_reason: "tool_calls",
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: `call_${counter}`,
                      function: {
                        name: reply.call.name,
                        arguments: JSON.stringify(reply.call.arguments),
                      },
                    },
                  ],
                },
              },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      };
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify(completion));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
