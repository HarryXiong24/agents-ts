/** Create the chat model from application settings supplied by the caller. */

import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { ChatGroq, type ChatGroqCallOptions } from "@langchain/groq";

import type { ModelConfig } from "../config/index.js";

/**
 * The chat model type used across the graph. Its call options include Groq's
 * response_format, which draft generation uses for JSON mode. Test fakes are
 * BaseChatModel instances that accept and ignore that option.
 */
export type ChatModel = BaseChatModel<ChatGroqCallOptions>;

/** Build the client; configuration loading and validation happen in config/. */
export function createModel(settings: ModelConfig): ChatModel {
  return new ChatGroq({
    model: settings.model,
    apiKey: settings.apiKey,
    baseUrl: settings.baseUrl,
    temperature: settings.temperature,
    timeout: settings.timeoutMs,
    maxRetries: settings.maxRetries,
  });
}
