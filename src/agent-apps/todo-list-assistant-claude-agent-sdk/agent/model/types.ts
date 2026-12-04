/** Request and response shapes on both sides of the bridge (only the fields it uses). */

// Anthropic Messages API: what Claude Code sends and expects back.

export type AnthropicBlock =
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

// OpenAI-compatible Chat Completions API: what Groq accepts and returns.

export type ChatMessage =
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
