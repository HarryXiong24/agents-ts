/** Translate an Anthropic Messages request to Groq, and Groq's answer back. */

import type { ModelConfig } from "../../config/index.js";
import type {
  AnthropicBlock,
  AnthropicMessage,
  AnthropicRequest,
  ChatCompletion,
  ChatCompletionRequest,
  ChatMessage,
} from "./types.js";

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
