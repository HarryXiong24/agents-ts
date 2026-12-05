# Todo List Assistant — Claude Agent SDK (TypeScript)

English | [简体中文](README.zh-CN.md)

The features of the Python `todo_list_assistant_agent`, rebuilt with the Claude
Agent SDK and a Groq model, one learning version at a time. **Current version: V4**
— console chat with a time tool, a calculator, study plans saved in SQLite and
saved conversations you can choose at startup. See
[docs/VERSIONS.md](docs/VERSIONS.md) for every version and what Claude Code
provides by itself in each.

| Tool                | Purpose                                                    |
| ------------------- | ---------------------------------------------------------- |
| `get_current_time`  | Read the computer's local date and time                    |
| `calculate`         | Add, subtract, multiply, or divide numbers                 |
| `save_study_plan`   | Add a plan, or update the minutes of the same project/date |
| `delete_study_plan` | Delete the plan with a given project and date              |

A study plan has exactly three fields: `project` (not blank), `minutes` (an integer
from 1 to 1440) and `date` (`YYYY-MM-DD`). Plans are saved in
the SQLite database `data/study_plans.sqlite` (table `study_plans`, one plan per
project and date), survive restarts and are shared by every conversation. Every
operation opens its own connection inside a transaction.

## How it works

The Claude Agent SDK starts the bundled Claude Code CLI as a subprocess. Claude
Code runs the agent loop and keeps the conversation history; this application
supplies the system prompt, serves the tools from an in-process MCP server, and
reads the reply of each turn.

Conversations are Claude Code's own session transcripts. At startup a menu lists
the saved conversations of this app (most recently used first): enter a number to
continue one, `0` to name a new one, or `exit`. Each conversation has its own
history; all of them share the study plans. The menu reads the transcript files
directly and needs no API key. If the last turn of a conversation failed, the
messages saved before the failure (for example a completed save) are kept, and your
next input continues from them.

Claude Code's system prompt is fixed for the session, so the saved plans reach the
model in two other ways: a `UserPromptSubmit` hook queries the database whenever an input
arrives and adds the current list next to it, and every save or delete result lists
all plans after the change. Older lists stay in the conversation; the prompt tells
the model the most recent one is the saved state.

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
(Bash, Read, Edit …) are off. Saved plans and conversations persist under `data/`.

## Layout

```text
todo-list-assistant-claude-agent-sdk/
  main.ts                 startup order and shutdown
  console.ts              conversation menu and You: / Assistant: loop
  terminal.ts             readline input
  config/                 .env, model settings and data directories
  agent/
    model/                Groq bridge (Anthropic Messages <-> Chat Completions)
      index.ts            the only export: startModelBridge()
    runtime.ts            Claude Code options and the chat session
    conversations.ts      saved conversations: list, start, resume, last-turn check
    hooks.ts              UserPromptSubmit hook: current plans for each input
    memory.ts             study plan database: table, load, save, delete, validation
    prompts.ts            prompt loader and plan list formatting
    prompt-templates/     Markdown sent to the model
    tools/                local tools and the in-process MCP server
  utils/async-queue.ts    the queue that feeds console inputs to Claude Code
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
