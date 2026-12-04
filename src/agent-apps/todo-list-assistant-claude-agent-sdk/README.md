# Todo List Assistant — Claude Agent SDK (TypeScript)

English | [简体中文](README.zh-CN.md)

The features of the Python `todo_list_assistant_agent`, rebuilt with the Claude
Agent SDK and a Groq model, one learning version at a time. **Current version: V1**
— console chat with a time tool and a calculator. See
[docs/VERSIONS.md](docs/VERSIONS.md) for every version and what Claude Code
provides by itself in each.

| Tool               | Purpose                                    |
| ------------------ | ------------------------------------------ |
| `get_current_time` | Read the computer's local date and time    |
| `calculate`        | Add, subtract, multiply, or divide numbers |

## How it works

The Claude Agent SDK starts the bundled Claude Code CLI as a subprocess. Claude
Code runs the agent loop and keeps the conversation history; this application
supplies the system prompt, serves the tools from an in-process MCP server, and
reads the reply of each turn.

Claude Code only speaks the Anthropic Messages API, so `agent/model/` starts a
local bridge that translates its requests to Groq's OpenAI-compatible API and the
answers back. The Groq key never leaves this process; Claude Code gets a random
token valid only for the bridge. The bridge is infrastructure: you can skip it while
learning (see the appendix of the [version guide](docs/VERSIONS.md)).

## Run

Requirements: Node.js 22 or later. From the repository root, install once with
`npm install`. Keep model settings in this application's own `.env` (copy
[`.env.example`](.env.example)):

```dotenv
GROQ_API_KEY=your-api-key
AGENT_MODEL=openai/gpt-oss-20b
GROQ_BASE_URL=https://api.groq.com
```

```bash
npm run todo-claude-agent-sdk
```

Type `exit` or `quit`, or press Ctrl+C or Ctrl+D, to stop. Only this application's
`.env` is read; it is ignored by Git. Claude Code's own files go to
`data/claude_home` and it works in `data/workspace`. Your `~/.claude` settings,
CLAUDE.md files and MCP servers are not loaded, and Claude Code's built-in tools
(Bash, Read, Edit …) are off. At V1 the conversation lasts as long as the process.

## Layout

```text
todo-list-assistant-claude-agent-sdk/
  main.ts                 startup order and shutdown
  console.ts              You: / Assistant: loop
  terminal.ts             readline input
  config/                 .env, model settings and data directories
  agent/
    model/                Groq bridge (Anthropic Messages <-> Chat Completions)
      index.ts            the only export: startModelBridge()
    runtime.ts            Claude Code options and the chat session
    prompts.ts            system prompt loader
    prompt-templates/     Markdown sent to the model
    tools/                local tools and the in-process MCP server
  tests/                  offline tests and the opt-in runtime test
  docs/VERSIONS.md        version learning guide
```

## Checks

```bash
npm run test:claude-agent-sdk                              # offline tests
TODO_TEST_CLAUDE_RUNTIME=1 npm run test:claude-agent-sdk   # Claude Code CLI + bridge + mock Groq
```

Tests use temporary directories, a fake key and a loopback mock of Groq; they never
read this application's `.env` or call Groq.
