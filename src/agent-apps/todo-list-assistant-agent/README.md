# Todo List Assistant Agent (TypeScript)

English | [简体中文](README.zh-CN.md)

A console-based Todo List Assistant Agent built with LangGraph.js. It combines seven
base local tools, optional skill tools and MCP tools, four graph nodes, rolling
conversation summaries, SQLite checkpoints, SQLite todo storage, and a custom State
reducer retaining recent tool call results, including rejected requests. Each todo
has exactly three fields: `project` (name), `minutes` (estimated duration), and
`date` (scheduled date).

This is the TypeScript port of the Python application
`src/agent_apps/todo_list_assistant_agent` in the `agents` repository. Tool names,
tool contracts, prompts, State fields, approval order, limits and storage layout
match the Python version; [TypeScript notes](#typescript-notes) lists where the
runtime differs. This README describes current usage and design; the
[Learning Guide](docs/VERSIONS.md) records the learning roadmap.

Code comments, tool descriptions, prompts, and terminal messages are in English. The
assistant replies in English by default and can use another language when
explicitly requested.

| Tool                             | Purpose                                                                    |
| -------------------------------- | -------------------------------------------------------------------------- |
| `get_current_time`               | Read the computer's local date and time                                    |
| `calculate`                      | Add, subtract, multiply, or divide numbers                                 |
| `save_todo`                      | Add a todo or update its estimated duration for the same name/date         |
| `delete_todo`                    | Delete the matching todo after human approval                              |
| `list_todos`                     | Query saved todos, optionally filtered by exact name/date                  |
| `generate_todo_draft`            | Request an unsaved arrangement for named tasks within a date/time budget   |
| `get_tool_history`               | Read the current conversation's retained recent tool executions            |
| `load_skill` / `read_skill_file` | Load a shipped playbook and read its references when skills are registered |
| `<server>_<tool>`                | Call configured MCP servers, with approval on by default                   |

## Todo fields and storage

Todos persist across restarts and are shared by conversations in this application.
Each conversation separately stores its messages, summary, and tool execution records.

| Stored field | Todo meaning                                  |
| ------------ | --------------------------------------------- |
| `project`    | Todo name                                     |
| `minutes`    | Estimated duration, an integer from 1 to 1440 |
| `date`       | Scheduled date in `YYYY-MM-DD` format         |

All three fields are required when saving. The save tool requires an integer for
`minutes`; booleans, numeric strings and fractional numbers are rejected rather than
converted. JSON has one number type, so `30.0` arrives as the integer `30`. There is
no completion/status field: saying a todo is done does not delete it or mark it
complete. Updating the same name and date changes only duration; changing a name or
date adds another record.

Todo records use `data/todos.sqlite`, the `todos` table and the `TodoItem` type.
`TodoStore` in `agent/memory.ts` provides `loadTodos()`, `saveTodo()` and
`deleteTodo()`; the model-facing tools are in `agent/tools/`. Conversations and
summaries use `data/todo_checkpoints.sqlite`. Both files live in this application's
own `data/` directory, which Git ignores.

## Run

Requirements: Node.js 22 or later. From the repository root, install once:

```bash
npm install
```

Keep model settings in this application's own `.env`, beside `main.ts`. Copy
[`.env.example`](.env.example) to `.env` and fill in your API key:

```dotenv
GROQ_API_KEY=your-api-key
AGENT_MODEL=openai/gpt-oss-20b
GROQ_BASE_URL=https://api.groq.com
```

Start the application from the repository root:

```bash
npm run todo-agent
```

Every launch opens a conversation menu:

```text
Conversations
1. home-todos
2. work-todos
0. New conversation
Type 'exit' to quit.
Choose a conversation:
```

Choose an existing conversation by number, or enter `0` and name a new
conversation. A new conversation is saved after its first message. Menu browsing and
quitting need no API key. Names are internal `thread_id` values and are
case-sensitive; surrounding whitespace is removed and empty or existing names are
rejected.

Type `exit` or `quit`, or press Ctrl+C or Ctrl+D, to stop. Ctrl+C while the agent is
working aborts that invocation; completed steps stay in the checkpoint and the next
launch resumes the unfinished turn. Model configuration is read only from this
application's `.env`, independently of the working directory. The file is parsed
without changing `process.env` and without expanding `${...}` references; shell
variables with the same names are not used.

The console reads lines with Node's `readline`, which edits whole Unicode characters.
Its line history is separate from the saved conversation.

This application runs independently of the create_agent version: it has its own
start command, `.env`, `mcp.json`, skills and `data/` directory.

## Try three conversations

Ordinary conversation needs no tool:

```text
You: Hello, help me organize my errands.
Assistant: ...
```

Arithmetic can require more than one tool call:

```text
You: If I have seven tasks taking 45 minutes each, how many hours is that? Calculate step by step.
Tool: Calculating 45 multiply 7.
Tool: Calculating 315 divide 60.
Assistant: That is 315 minutes, or 5.25 hours.
```

This is an illustrative trace; actual wording and tool-call order depend on the
model. Conversation history lets the model reuse information from an earlier turn,
and "What time is it?" shows the time tool, which returns `YYYY-MM-DD HH:MM:SS`.

## Read one block at a time

1. `agent/tools/`: how `tool()`, a zod schema and a description expose a function.
2. `config/` and `agent/model.ts`: configuration followed by model creation.
3. `agent/memory.ts` and `agent/prompts.ts`: how todos are stored and inserted into
   the system prompt.
4. `agent/middleware/`: approval, observation and error formatting around one call.
5. `agent/state.ts` and `agent/nodes/tools.ts`: how the tools node returns new
   records and a reducer merges them. Then `agent/nodes/model.ts`,
   `agent/nodes/summarize.ts` and `agent/graph.ts` for the loop and routing.
6. `agent/checkpoints.ts`, `terminal.ts` and `console.ts`: the conversation menu and
   the chat loop with its `thread_id`.
7. `agent/schemas.ts` and `agent/nodes/draft.ts`: structured output, user-constraint
   checks, checkpointed proposals and one final reply.
8. `main.ts`: startup order and resource lifetime.

The core loop is:

```text
User input -> Summary check -> Model node
                |-- Ordinary tool calls -> Tools node -> Model node
                |-- Draft request -> Tools node -> Draft node -> END
                |-- Natural reply -> END -> wait for user input
```

`bindTools()` exposes names, schemas and descriptions. The model returns a request;
the tools node executes it and sends ToolMessages back to the model. Models do not
always follow instructions perfectly; the printed tool lines show what actually ran.

## Skills

Skills are trusted playbooks in `skills/<name>/SKILL.md`: YAML frontmatter with a
`name` matching the directory and a `description`, followed by Markdown
instructions. Optional `.md`/`.txt` files under `references/` are loaded as read-only
text. Scripts and assets are never loaded or run. `agent/skills.ts` loads every skill
once at startup; a malformed skill stops startup.

| Skill          | Use                                                                         |
| -------------- | --------------------------------------------------------------------------- |
| `study-plan`   | Turn a learning goal into named sessions and request an unsaved draft       |
| `todo-cleanup` | Review saved todos for duplicates and overloaded days without changing them |

Progressive disclosure keeps context small. Every model call sees each skill's name
and description. After `load_skill` succeeds, its full instructions appear under
"Active skill instructions" in later calls. `load_skill` must run alone in its batch;
the tools node then commits the name to `active_skills` (at most two, newest last).
`read_skill_file` reads only references of an active skill, from the preloaded map.
Skill text is guidance: it cannot skip approval, validation or limits.

## MCP servers

Copy [`mcp.example.json`](mcp.example.json) to `mcp.json` (ignored by Git) to add
external tools. The example starts this application's pomodoro server:

```json
{
  "mcpServers": {
    "pomodoro": {
      "transport": "stdio",
      "command": "node",
      "args": ["--import", "tsx", "mcp-servers/pomodoro.ts"],
      "cwd": ".",
      "require_approval": false
    }
  }
}
```

| Field              | Meaning                                                                        |
| ------------------ | ------------------------------------------------------------------------------ |
| `transport`        | `stdio` (default) or `streamable_http`                                         |
| `command` / `args` | stdio program and arguments; the literal `node` means the running Node binary  |
| `env`              | Extra variables for a stdio server; it otherwise gets only safe defaults       |
| `cwd`              | stdio working directory; a relative path resolves against this app's directory |
| `url` / `headers`  | streamable HTTP endpoint and headers                                           |
| `tools`            | Optional allowlist of the server's tool names                                  |
| `require_approval` | Pause each call for console approval; defaults to `true`                       |
| `timeout`          | Seconds for connecting and for each call; default 30, at most 600              |

Server names use lowercase letters, digits and single `_`/`-` separators, and each
remote tool becomes `<server>_<tool>`. A name that collides with a local tool stops
startup. `${NAME}` placeholders in any string resolve from this application's `.env`
only. stdio servers are spawned without a shell, so resolved values stay literal.

`agent/mcp.ts` opens every server at startup, keeps the sessions for the whole chat
and closes them on exit. A server that fails to start stops startup. A tool error
reported by the server (`isError`) becomes an error ToolMessage for the model; a lost
connection or timeout ends the turn with a message. Results are flattened to text and
treated as data, not instructions.

## Persistent conversations

`SqliteSaver` from `@langchain/langgraph-checkpoint-sqlite` stores each conversation
by `thread_id`. On every launch the menu lists saved threads. If the previous run
stopped mid-turn, the console resumes it before asking for new input; a pending
approval is shown first.

## Todo arrangement drafts

`generate_todo_draft` validates distinct task names, one date and a total budget
(1-1440 minutes, at least one minute per task). It must be the only call in its
batch. The tools node clears any previous proposal, then the draft node asks the
model for one JSON object (Groq JSON mode), validates it with zod, checks that every
task appears once on the requested date within the budget, and ends the turn with
one fixed reply. A valid proposal is kept in `todo_draft`; nothing is written to the
todo database. A failed candidate is reported, never saved, and not retried.

## Per-turn model and tool limits

| Setting (`config/agent.ts`) | Default | Meaning                                                     |
| --------------------------- | ------- | ----------------------------------------------------------- |
| `maxModelCallsPerTurn`      | 6       | Completed ReAct model calls per user turn                   |
| `maxToolCallsPerTurn`       | 8       | Individual tool requests per user turn                      |
| `recursionLimit`            | 20      | Graph steps per invocation                                  |
| `summaryTriggerTokens`      | 500     | Approximate history size that triggers a summary            |
| `summaryKeepTurns`          | 2       | Complete recent turns kept verbatim besides the current one |
| `toolHistoryLimit`          | 10      | Retained tool records per conversation                      |
| `maxActiveSkills`           | 2       | Active skill names kept per conversation                    |

A batch that would exceed the tool budget is rejected before any effect or approval
prompt, every call gets an error result, and the turn ends with a fixed reply. When
the model-call limit is reached, the model node returns a fixed reply without
calling the provider. New console input resets both counters; resumes keep them.

## Error handling and model SDK retries

Only known input errors become tool results that the model can correct: zod
argument failures, `InputValueError`/`InputTypeError` from validation, and MCP
`isError` results. Database failures, provider errors, MCP connection failures and
program errors propagate; the console prints a message for the known kinds and
stops the chat, keeping checkpoints. `maxRetries: 1` lets LangChain retry one failed
provider request; there is no extra node or tool retry loop.

## Rolling conversation summaries

Before each new turn's first model call, the summarize node estimates the history
size with `countTokensApproximately`. Above the threshold, it summarizes complete
older turns (never splitting a tool request from its result), stores the text in
`summary`, and removes the summarized messages with `RemoveMessage`. Older
checkpoints remain in the database. An empty or truncated summary stops the turn and
keeps the original messages.

## State and tool execution history

| Field                                            | Update rule                                          |
| ------------------------------------------------ | ---------------------------------------------------- |
| `messages`                                       | Messages reducer: append, replace by ID, remove      |
| `summary`                                        | Replaced by the summarize node                       |
| `tool_history`                                   | Reducer appends new records and keeps the latest ten |
| `todo_draft`                                     | Replaced by the tools and draft nodes                |
| `model_calls_this_turn` / `tool_calls_this_turn` | Replaced with new totals                             |
| `active_skills`                                  | Reducer moves reloaded names last and keeps two      |

Each record has `tool_name`, `tool_args`, `result` and `timestamp` (local time with
UTC offset). History lookups are not recorded.

## Human approval and tool observation

`delete_todo` and MCP tools of servers with `require_approval: true` call
LangGraph's `interrupt()` before running. The checkpoint saves the pending request;
the console shows it and resumes with `new Command({ resume: { [id]: { approved } } })`.
Approval wraps observation, so execution timing starts only after approval. Each
call prints its name, ID, status and elapsed time.

### Checkpointed tool calls

The tools node runs each call as a LangGraph `task("execute_tool", ...)`, one after
another. When a later call pauses for approval, earlier completed calls in the same
batch are not run again on resume: their task results are read from the checkpoint.
The paused task itself restarts from its beginning.

## Project layout

```text
todo-list-assistant-agent/
  main.ts                 startup, resource lifetime
  console.ts              menu, chat loop, approval prompts, error messages
  terminal.ts             readline input with buffering and Ctrl+C handling
  config/                 .env, agent settings, model settings, mcp.json parsing
  agent/
    graph.ts              StateGraph assembly, edges, compile
    state.ts              AgentState and reducers
    nodes/                model, tools, summarize, draft nodes
    middleware/           approval, observation, error formatting
    tools/                local tools and createTools()
    memory.ts             TodoStore (SQLite)
    checkpoints.ts        checkpoint file and thread list
    mcp.ts                MCP sessions and remote tool wrappers
    skills.ts             skill loading
    prompts.ts            prompt templates and builders
    prompt-templates/     Markdown sent to the model
  mcp-servers/pomodoro.ts example stdio MCP server
  skills/                 shipped skills
  tests/                  offline tests
```

## TypeScript notes

- **Tool-call wrappers**: LangGraph.js `ToolNode` has no `wrapToolCall` hook and its
  error handling is all-or-nothing. The tools node therefore composes approval,
  observation and error formatting itself around a single-call `runTool()`, which
  builds the same `ToolRuntime` that `ToolNode` injects.
- **MCP**: Node runs sessions and graph code on one event loop, so no private loop
  or thread is needed; sessions close in a `finally` block.
- **Draft JSON mode**: LangChain JS `includeRaw` does not report parse errors, so the
  draft node calls the model with `response_format: json_object` and validates the
  text with zod itself.
- **State**: `StateSchema` with `MessagesValue` and `ReducedValue` replaces
  `MessagesState` and `Annotated` reducers. Field names stay snake_case because they
  are checkpoint data.

## Offline checks

From the repository root:

```bash
npm run test:agent   # this application's tests
npm run check        # tsc, ESLint, Prettier check and all tests
```

Tests use LangChain's `fakeModel`, temporary SQLite files and the local pomodoro
server. They never read this application's `.env`, `mcp.json` or `data/`. They do
not verify a real provider's tool selection or wording.
