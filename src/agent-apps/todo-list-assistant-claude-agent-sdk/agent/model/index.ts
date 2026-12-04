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

export { startModelBridge, type ModelBridge } from "./bridge.js";
