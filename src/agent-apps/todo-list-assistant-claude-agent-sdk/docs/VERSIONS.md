# Version Learning Guide

English | [简体中文](VERSIONS.zh-CN.md) · [Usage](../README.md)

## Version overview

This application rebuilds every feature of the Python
`src/agent_apps/todo_list_assistant_agent` (the hand-built LangGraph todo
assistant) with the Claude Agent SDK and a Groq model, following that
application's learning path version by version. The last column says what Claude
Code already provides for that version; everything else is application code.

| Version      | What is added (same as the Python learning path)                  | Learning focus here                            | Built into Claude Code                                                 |
| ------------ | ----------------------------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------- |
| V1 (current) | Console chat, time/calculator tools, minimal ReAct loop           | SDK session and in-process tools               | The ReAct loop, tool dispatch and in-session message history           |
| V2           | Three-field todos, save/update/delete tools, file persistence     | Tool contracts and validation                  | Nothing: business tools are application code                           |
| V3           | SQLite todo storage, prompt templates, module boundaries          | Transactions and module layout                 | Nothing: storage is application code                                   |
| V4           | Persistent conversations, conversation menu, resume after failure | Sessions instead of checkpoints                | Session transcripts, `resume`, `listSessions`, `renameSession`         |
| V5           | Rolling summaries of older turns                                  | Runtime-owned compaction                       | Automatic context compaction (no custom 500-token threshold)           |
| V6           | Tool execution history and a history lookup tool                  | Hooks as the place to observe tools            | `PostToolUse` / `PostToolUseFailure` hook events; records are app code |
| V7           | Tool observation and human approval                               | Permission order and in-turn approval          | `canUseTool` permission callback and `PreToolUse` hooks                |
| V8           | Structured todo drafts with business validation                   | Structured output versus local validation      | `outputFormat` JSON Schema output; business checks are app code        |
| V9           | Per-turn model/tool limits, error classification, SDK retries     | Bounds the CLI owns versus bounds the app owns | `maxTurns` and request retries; the tool quota is a hook in app code   |
| V10          | MCP servers from a local `mcp.json`                               | Handing MCP connections to Claude Code         | Claude Code is the MCP client (stdio and HTTP)                         |
| V11          | Skills with progressive disclosure                                | Native skill discovery                         | Skill catalog, on-demand loading and the `Skill` tool                  |

Each version is built only when the user asks for it. Rows after V1 describe the
planned mapping and are not implemented yet; their "built in" notes are checked
again when the version is built.

The running code is **version 1**. Code, prompts, tool descriptions and terminal
messages are in English; exit with `exit` or `quit`.

There are no graph nodes. Claude Code runs the agent loop in a subprocess; the
application appears where it starts that process, serves tools, connects the model
and reads messages. Diagrams mark Claude Code's parts as such.

## Version 1: console chat and minimal ReAct

### Learning goal

Follow one input through the complete cycle: user input, model decision, tool
execution, tool observation and final answer, while Claude Code runs the cycle.
Understand which of the Python version's blocks you no longer write. The Groq
bridge that connects the model is infrastructure, not part of this goal; see the
[appendix](#appendix-the-groq-model-bridge).

### Component diagram

```mermaid
flowchart TD
    A[Console input] -->|one user message| B[ClaudeSession]
    B --> C["Claude Code CLI subprocess (built in): ReAct loop + message history"]
    C -->|"POST /v1/messages (Anthropic format)"| D["Groq bridge (infrastructure, see appendix)"]
    D -->|Chat Completions| E[Groq model]
    E --> D --> C
    C -->|tool call over the SDK control channel| F[In-process MCP server]
    F --> G[get_current_time / calculate]
    G -->|tool result| C
    C -->|result message| H[Print answer]
    H -->|next input, same process| A
```

### Building blocks

| Block                       | Location                                               | What to understand                                                            |
| --------------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------- |
| Local tools                 | `agent/tools/time.ts`, `agent/tools/calculator.ts`     | `tool(name, description, zodShape, handler)`; the description is the contract |
| Tool server                 | `createToolServer()` in `agent/tools/index.ts`         | An in-process MCP server; tools are named `mcp__todo__<tool>`                 |
| Agent loop                  | Built into Claude Code                                 | Replaces the Python model node, tool node and `route_after_model()`           |
| Session options             | `buildOptions()` / `claudeEnv()` in `agent/runtime.ts` | Prompt, model, tools, isolation, and where Claude Code sends model requests   |
| Conversation                | `ClaudeSession` in `agent/runtime.ts`                  | One process per chat; Claude Code keeps the message history                   |
| Console loop                | `chat()` in `console.ts`                               | Sends only the new input; history is not resent                               |
| Startup                     | `main()` in `main.ts`                                  | Configuration, bridge, session, chat, then close everything                   |
| Model connection (optional) | `startModelBridge()` in `agent/model/`                 | A black box returning `url` and `token`; details in the appendix              |

### From the Python version to this one

| Python `todo_list_assistant_agent` V1                      | Here                                                             |
| ---------------------------------------------------------- | ---------------------------------------------------------------- |
| `create_model()` builds `ChatGroq`                         | `startModelBridge()` serves Groq to Claude Code (`agent/model/`) |
| `@tool` functions, `bind_tools()`                          | `tool()` + `createSdkMcpServer()`; Claude Code sends the schemas |
| `call_model()` node, `ToolNode`, `route_after_model()`     | Built in: Claude Code's loop                                     |
| `chat()` keeps `[*messages, HumanMessage(text)]`           | Built in: the session keeps history; `chat()` sends one input    |
| `.env` with `GROQ_API_KEY`, `AGENT_MODEL`, `GROQ_BASE_URL` | Same keys in this application's `.env`                           |

### Reading order

1. Read `agent/tools/time.ts` and `agent/tools/calculator.ts` to see functions
   become tools, then `createToolServer()`.
2. Read `claudeEnv()` and `buildOptions()` in `agent/runtime.ts`: which fields aim
   Claude Code at the model, and which keep your own Claude Code setup out.
3. Read `ClaudeSession`: the input generator, `runTurn()` and `close()`.
4. Read `chat()` and `main()` to connect the startup steps.

Skip `agent/model/` on the first pass. Treat `startModelBridge()` as a black box:
it returns a `url` and a `token`, and `claudeEnv()` hands them to Claude Code as
`ANTHROPIC_BASE_URL` and `ANTHROPIC_API_KEY`. Its details are in the appendix.

### Exercises

- Greet the assistant and observe an answer without a `Tool:` line.
- Ask for the current time and observe the time tool's line.
- Ask how many hours seven 45-minute tasks take; observe the first result becoming
  the second calculation's input.
- Say "I only have 30 minutes a day", then ask how much that is in a week.
- Change `AGENT_MODEL` in `.env` to another Groq model and repeat.

### Self-check

- Which Python V1 blocks are built into Claude Code here, and which are still yours?
- Why does `chat()` send only the new input?
- Where does the Groq key live, and what does Claude Code receive instead?
- What do `tools: []`, `settingSources: []` and `strictMcpConfig: true` keep out?

### Verification

```bash
npm run test:claude-agent-sdk                              # offline tests
TODO_TEST_CLAUDE_RUNTIME=1 npm run test:claude-agent-sdk   # Claude Code CLI + bridge + mock Groq
```

- `tests/v1.test.ts` (8 tests): calculator results and errors, time format, tool
  names, configuration, isolation options, request and response translation, SSE
  event order, bridge token check, `count_tokens` 404 and Groq error pass-through,
  and the console loop.
- `tests/runtime.test.ts` (opt-in): the bundled Claude Code CLI 2.1.332 through the
  bridge to a loopback mock of Groq. Only the two local tools reach the model, the
  system prompt arrives, the tool result returns as a `tool` message, and the second
  input carries the first exchange.
- One live check with the real Groq key on 2026-12-03: "How many hours are seven
  45-minute tasks?" made two `calculate` calls (45×7, then 315÷60) and answered
  5.25 hours in 1.6 s with three Groq requests and no background requests.
- `npm run check` passes.

## Learning roadmap status

V1 is implemented. V2–V11 follow the Python application's learning path and are
added one at a time when the user asks for the next version.

## Recording future versions

For each new version, update its overview row (including what is built into Claude
Code) and append a section with the same parts: learning goal, component diagram,
building blocks, mapping from the Python version, reading order, exercises,
self-check and verification. Update both language editions together.

## Appendix: the Groq model bridge

Optional reading: it explains how Groq is connected, and no version depends on its
details. It exists only because Claude Code needs an Anthropic endpoint and Groq
does not offer one.

Claude Code only calls the Anthropic Messages API (`POST /v1/messages`) and Groq
offers an OpenAI-compatible Chat Completions API without an Anthropic endpoint.
`agent/model/` starts a loopback HTTP server and passes its address to Claude Code
as `ANTHROPIC_BASE_URL`:

- **Request:** text blocks of the `system` array become one system message;
  `tool_use` blocks become `tool_calls`; `tool_result` blocks become `tool`
  messages; `tools` become functions. Thinking blocks are dropped.
- **Response:** Groq's message becomes `text` and `tool_use` blocks with a mapped
  `stop_reason`, streamed as the full SSE sequence (`message_start` …
  `message_stop`) because Claude Code requests streaming. Groq itself is called
  without streaming.
- **Errors:** Groq's status, message and `Retry-After` pass through as Anthropic
  error JSON, so Claude Code's own retry logic applies (`CLAUDE_CODE_MAX_RETRIES=1`).
- **Secrets:** the Groq key stays in this process. Claude Code receives a random
  token valid only for this bridge. `count_tokens` returns 404, so Claude Code
  estimates context size itself.

Reading order in `agent/model/`: `index.ts` (the only export), `types.ts` (the two
API shapes), `translate.ts` (`toChatCompletion()` and `toAnthropicMessage()`),
`sse.ts` (`toServerSentEvents()`), then `bridge.ts` (`startModelBridge()`).

Self-check: why is the response streamed as SSE even though Groq is called without
streaming?
