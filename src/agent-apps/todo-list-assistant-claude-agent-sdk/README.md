# Todo List Assistant — Claude Agent SDK (TypeScript)

English | [简体中文](README.zh-CN.md)

The features of the Python `todo_list_assistant_agent`, rebuilt with the Claude
Agent SDK and a Groq model, one learning version at a time. **Current version: V11**
— console chat with a time tool, a calculator, todos saved in SQLite, saved
conversations you can choose at startup, rolling summaries of older turns, a
history of the tools each conversation ran, human approval before a deletion,
checked, unsaved drafts that propose durations for named tasks, per-input
limits with classified errors, tools from external MCP servers listed in a
local `mcp.json`, and skills: playbooks the model loads only when a request
matches them. See
[docs/VERSIONS.md](docs/VERSIONS.md) for every version and what Claude Code
provides by itself in each.

| Tool                  | Purpose                                                                             |
| --------------------- | ----------------------------------------------------------------------------------- |
| `get_current_time`    | Read the computer's local date and time                                             |
| `calculate`           | Add, subtract, multiply, or divide numbers                                          |
| `save_todo`           | Add a todo, or update the estimated duration of the same name/date                  |
| `delete_todo`         | Delete the todo with a given name and date, after your approval                     |
| `list_todos`          | Show saved todos, optionally matching an exact name and/or date                     |
| `generate_todo_draft` | Propose durations for named tasks on one date within a total budget, without saving |
| `get_tool_history`    | Read this conversation's recent tool calls (the latest ten)                         |
| `Skill`               | Claude Code's own tool: load a listed skill's instructions into the conversation    |
| `read_skill_file`     | Read a reference file of a recently loaded skill                                    |

A todo has exactly three fields: `project` (the todo name, not blank), `minutes`
(the estimated duration, an integer from 1 to 1440) and `date` (the scheduled date,
`YYYY-MM-DD`). There is no completion field. Todos are saved in the SQLite database
`data/todos.sqlite` (table `todos`, one todo per name and date), survive restarts and
are shared by every conversation. Every operation opens its own connection inside a
transaction. Study plans and conversations from versions before V5 are not read.

## How it works

The Claude Agent SDK starts the bundled Claude Code CLI as a subprocess. Claude
Code runs the agent loop and keeps the conversation history; this application
supplies the system prompt, serves the tools from an in-process MCP server, and
reads the reply of each turn.

Conversations are Claude Code's own session transcripts. At startup a menu lists
the saved conversations of this app (most recently used first): enter a number to
continue one, `0` to name a new one, or `exit`. Each conversation has its own
history; all of them share the todos. The menu reads the transcript files
directly and needs no API key. If the last turn of a conversation failed, the
messages saved before the failure (for example a completed save) are kept, and your
next input continues from them.

Long conversations are summarized. Before an input, when the conversation since the
last summary reaches about `SUMMARY_TRIGGER_TOKENS` estimated tokens (default 500)
and has at least three finished turns, the app sends Claude Code's `/compact`
command with extra rules for todo conversations. Claude Code writes the summary and
replaces the older messages with it; the console prints a `Context:` line after the
answer. The todo list always comes from the database, never from the summary.

Every finished tool call is recorded: Claude Code calls the app's `PostToolUse` hook
after a successful call and `PostToolUseFailure` after a failed one, and the app
writes the tool name, arguments, result text and time to `data/tool_history.sqlite`,
keeping the latest ten records of each conversation. Ask "Which tools ran?" and the
model reads them with `get_tool_history`. The records are kept apart from the
transcript, so summaries and restarts do not remove them; lookups are not recorded.

Deletions need your approval. Claude Code asks the app's `canUseTool` callback before
every tool call; the callback lets the other tools run and, for `delete_todo`, shows
the tool, call ID and arguments and waits for `y`, `n` or `exit`. Only an approved
call runs. A rejection is sent to the model as "not executed" and recorded in the
tool history; `exit` (or Ctrl+C/Ctrl+D) refuses the call, stops the turn and ends the
chat. Each executed call prints `Tool call started` and `Tool call finished` lines
with its status and elapsed time.

Drafts propose; they never save. Ask, for example, "Propose Python and English on
2026-11-09 within 90 minutes": the model calls `generate_todo_draft` with the task
names, date and budget, and the app runs a separate one-shot Claude Code query with
a JSON Schema output format. Claude Code checks the reply against the schema; the
app checks it again and then checks your requirements (each task once, the date,
the total budget). A valid draft is printed as the reply and the turn ends there;
a failed one is explained, with no retry. The latest valid draft is kept per
conversation in `data/todo_drafts.sqlite`, survives restarts and summaries, and is
given to the model with each input apart from the saved todos. Saving it takes a
separate request, which the model carries out with `save_todo`, one call per todo.
A draft request must be the only tool call in its step; mixed with other calls, it
and they are refused without running.

Each input may use at most 6 model requests and 8 tool calls (`config/limits.ts`).
At the model-request limit, the turn stops after the last requested tools have run;
a batch of tool calls that would pass the tool-call limit is refused whole, before
any approval prompt. Either way the reply says what happened, the completed work is
kept and the next input starts a new allowance. A tool input the model can correct,
such as division by zero or an invalid date, goes back to it as "Tool input is
invalid ...". A database failure stops the turn and the chat instead. A failed
model request is retried once by Claude Code (`maxRetries` in `config/model.ts`); if it still
fails, the console explains it by its HTTP status (key, permission, model, request
format, rate limit, timeout, connection or server) and ends the chat.

External tools come from MCP servers listed in this application's `mcp.json`
(ignored by Git). Claude Code is the MCP client: it starts each stdio server or
connects to each streamable HTTP server, offers the tools to the model as
`mcp__<server>__<tool>` and calls them. At startup the app waits for the servers,
stops if one fails or lacks a tool its `tools` allowlist names, hides the server's
other tools, and prints the external tool names. External calls ask for approval
unless the server sets `"require_approval": false`, and they count toward the
tool-call limit. `mcp.example.json` starts the bundled read-only pomodoro server
(`mcp-servers/pomodoro.ts`), which splits a duration into focus blocks:

```bash
cp mcp.example.json mcp.json   # in this application's directory
```

A stdio server starts in `data/workspace`, so relative paths in its `args` begin
there, and `"command": "node"` means the Node.js running the app. A value written
`${NAME}` is read from this application's `.env`, so secrets stay out of `mcp.json`.

Skills follow the Agent Skills layout: one directory per skill under `skills/`, each
with a `SKILL.md` that starts with YAML frontmatter (`name`, `description`) and may
have text files under `references/`. The two shipped skills are Python's:
`study-plan` turns a learning goal into a draft of study sessions, and
`todo-cleanup` suggests merging duplicates and lightening overloaded days without
changing anything. They are disclosed progressively:

| Stage           | When                             | What the model receives                                  |
| --------------- | -------------------------------- | -------------------------------------------------------- |
| 1. Catalog      | Every request                    | Each skill's name and description, listed by Claude Code |
| 2. Instructions | After `Skill` with `todo:<name>` | The `SKILL.md` body, as a message in the conversation    |
| 3. References   | `read_skill_file(name, path)`    | A `references/*.md` or `*.txt` file, as a tool result    |

The app checks every skill at startup (a malformed one stops it) and hands the
checked skills to Claude Code as a small plugin it rewrites under
`data/todo_skills_plugin`, so Claude Code lists them as `todo:study-plan` and
`todo:todo-cleanup`; its own bundled skills stay hidden. A load counts toward the
tool-call limit and must be alone in its batch. `read_skill_file` reads only the
two most recently loaded skills of the conversation (kept in
`data/active_skills.sqlite`). Skills are guidance from reviewed files: they cannot
skip approval, validation or limits. To add one, create `skills/<name>/SKILL.md`
and restart. Without a `skills/` directory there is neither skill tool nor skills
prompt.

Claude Code's system prompt is fixed for the session, so the saved todos reach the
model in two other ways: a `UserPromptSubmit` hook queries the database whenever an input
arrives and adds the current list next to it, and every save or delete result lists
all todos after the change. Older lists stay in the conversation; the prompt tells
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
SUMMARY_TRIGGER_TOKENS=500
```

```bash
npm run todo-claude-agent-sdk
```

Type `exit` or `quit`, or press Ctrl+C or Ctrl+D, to stop. Only this application's
`.env` is read; it is ignored by Git. Claude Code's own files go to
`data/todo_claude_home` and it works in `data/workspace`. Your `~/.claude` settings,
CLAUDE.md files and MCP servers are not loaded (only this application's `mcp.json`
is), and Claude Code's built-in tools
(Bash, Read, Edit …) are off except `Skill`. Saved todos, conversations, tool history, drafts and active skills persist
under `data/`.

## Layout

```text
todo-list-assistant-claude-agent-sdk/
  main.ts                 startup order and shutdown
  console.ts              conversation menu and You: / Assistant: loop
  terminal.ts             readline input
  mcp.example.json        a shareable mcp.json: the bundled pomodoro server
  mcp-servers/pomodoro.ts a small stdio MCP server, started by Claude Code
  skills/                 Python's skills: SKILL.md files and their references
  config/                 .env, model settings, limits, mcp.json and data directories
  agent/
    model/                Groq bridge (Anthropic Messages <-> Chat Completions)
      index.ts            the only export: startModelBridge()
    runtime.ts            Claude Code options and the chat session
    conversations.ts      saved conversations: list, start, resume, last-turn check
    summaries.ts          when to summarize, and the /compact request
    hooks.ts              hooks: current todos for each input, tool call records
    approval.ts           canUseTool: batch rules, then allow local tools or ask
    tool-batches.ts       each reply's tool calls; the batch rules
    turn-control.ts       each input's tool-call allowance and a stop a tool requests
    errors.ts             input errors and storage errors
    mcp.ts                external MCP servers: Claude Code configs, startup check
    skills.ts             skill loader and the plugin Claude Code reads
    active-skills.ts      each conversation's most recently loaded skills
    tool-history.ts       tool history database: record and load, latest ten kept
    schemas.ts            draft request and draft schemas, requirement checks
    draft.ts              the separate structured-output query, checks and reply text
    drafts.ts             latest draft database: one per conversation
    memory.ts             todo database: table, load, save, delete, validation
    prompts.ts            prompt loader, todo list and draft formatting
    prompt-templates/     Markdown sent to the model
    tools/                local tools (read_skill_file included) and the in-process MCP server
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
