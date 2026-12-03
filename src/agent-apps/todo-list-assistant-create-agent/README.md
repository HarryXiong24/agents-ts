# Todo List Assistant Create Agent (TypeScript)

English | [简体中文](README.zh-CN.md)

A console todo assistant built with LangChain's `createAgent` and application
middleware. It offers the same todo features as the hand-built LangGraph
application in `../todo-list-assistant-agent`, but lets `createAgent` own the
ReAct loop. Each todo has exactly three fields: `project` (name), `minutes`
(estimated duration) and `date` (scheduled date).

This is the TypeScript port of the Python application
`src/agent_apps/todo_list_assistant_create_agent` in the `agents` repository. Tool
names, tool contracts, prompts, State fields, approval order and limits match the
Python version. [docs/COMPARISON.md](docs/COMPARISON.md) explains how this
application differs from the hand-built graph and where LangChain JS behaves
differently from LangChain Python.

| Tool                             | Purpose                                                                  |
| -------------------------------- | ------------------------------------------------------------------------ |
| `get_current_time`               | Read the computer's local date and time                                  |
| `calculate`                      | Add, subtract, multiply, or divide numbers                               |
| `save_todo`                      | Add a todo or update its estimated duration for the same name/date       |
| `delete_todo`                    | Delete the matching todo after human approval                            |
| `list_todos`                     | Query saved todos, optionally filtered by exact name/date                |
| `get_tool_history`               | Read the current conversation's retained recent tool executions          |
| `generate_todo_draft`            | Generate, validate and present an unsaved arrangement, then end the turn |
| `load_skill` / `read_skill_file` | Load a shipped playbook and read its references                          |
| `<server>_<tool>`                | Call configured MCP servers, with approval on by default                 |

## Run

Requirements: Node.js 22 or later. From the repository root, install once:

```bash
npm install
```

Copy [`.env.example`](.env.example) to `.env` in this directory and fill in your key:

```dotenv
GROQ_API_KEY=your-api-key
AGENT_MODEL=openai/gpt-oss-20b
GROQ_BASE_URL=https://api.groq.com
```

Start from the repository root:

```bash
npm run todo-create-agent
```

The conversation menu, exit words, Ctrl+C/Ctrl+D behavior and resume of unfinished
turns work as in the hand-built application. This application has its own start
command, `.env`, `mcp.json`, skills and `data/` directory (`data/todos.sqlite`,
`data/todo_checkpoints.sqlite`), so the two applications never share conversations
or todos and can run at the same time.

## How the agent is assembled

`agent/agent.ts` calls `createAgent` with the tools, the system prompt, the full
`AgentState` schema, a checkpointer and this middleware list:

| Middleware                    | Hooks                         | Responsibility                                                   |
| ----------------------------- | ----------------------------- | ---------------------------------------------------------------- |
| `humanInTheLoopMiddleware`    | `afterModel`                  | Pause `delete_todo` and MCP tools for approval (built in)        |
| `turnControlMiddleware`       | `wrapModelCall`, `afterModel` | Model-call limit, tool budget, one tool per model response       |
| `historyMiddleware`           | `beforeModel`, `afterAgent`   | Collect ToolMessages of the current turn into `tool_history`     |
| `summarizationMiddleware`     | `beforeModel`                 | Summarize older messages, keeping the last 6 (built in)          |
| `contextMiddleware`           | `wrapModelCall`               | Fresh saved todos and latest draft in the system prompt          |
| `skillsMiddleware`            | `wrapModelCall`               | Skill catalog and active skill instructions                      |
| `toolExecutionMiddleware`     | `wrapToolCall`                | Print each call; turn known input errors into error ToolMessages |
| `draftPresentationMiddleware` | `afterAgent`                  | Present the return-direct draft reply once                       |

Hook order: `before*` hooks run in list order, `after*` hooks in reverse order, and
`wrap*` hooks nest with the first entry outermost. So `turnControlMiddleware`
checks a batch before the approval middleware can pause it, and its model-call check
wraps every model request.

## Behavior

- **One tool per model response.** A response with several tool calls is declined
  as a whole (each call gets an error result) and the model is asked again. A batch
  that would exceed the tool budget is declined and the turn ends.
- **Budgets.** At most 6 model calls and 8 tool requests per user turn. A request
  reserves its budget before approval, so a rejected request still counts. When the
  model-call limit is reached, a fixed reply ends the turn without a provider call.
- **Approval.** The console shows each pending action and answers the built-in HITL
  interrupt with `{ decisions: [{ type: "approve" }] }` or a `reject` decision with
  a message. A rejected call becomes an error ToolMessage and is recorded in history.
- **Drafts.** `generate_todo_draft` validates its arguments, asks the model for one
  JSON object, validates it, stores a valid proposal in `todo_draft`, and returns a
  `Command`. As a return-direct tool it ends the loop; `draftPresentationMiddleware`
  shows the prepared reply. Nothing is written to the todo database.
- **Summaries.** The built-in summarizer replaces older messages with one summary
  message once history passes about 500 tokens, keeping the last 6 messages. The
  console prints a notice when this happens.
- **History.** Records have `tool_name`, `tool_args`, `result` and `timestamp`;
  the latest 10 are kept per conversation, and history lookups are not recorded.
- **Skills and MCP.** Skills, `mcp.json` fields and MCP error handling are the same
  as in the hand-built application; see its README.

## Project layout

```text
todo-list-assistant-create-agent/
  main.ts            startup, resource lifetime
  console.ts         menu, chat loop, HITL decisions, error messages
  terminal.ts        readline input
  config/            .env, agent settings, model settings, mcp.json parsing
  agent/
    agent.ts         createAgent call and middleware order
    state.ts         AgentState and per-middleware state schemas
    middleware/      one module per middleware responsibility
    tools/           local tools, the draft tool and createTools()
    memory.ts        TodoStore (SQLite)
    checkpoints.ts   checkpoint file and thread list
    mcp.ts           MCP sessions, wrappers and approval names
    skills.ts        skill loading
    prompts.ts       prompt templates and builders
  mcp-servers/       example stdio MCP server
  skills/            shipped skills
  tests/             offline tests
```

## Offline checks

```bash
npm run test:create-agent   # this application's tests
npm run check               # tsc, ESLint, Prettier check and all tests
```

Tests use LangChain's `fakeModel`, temporary SQLite files and the local pomodoro
server. They never read this application's `.env`, `mcp.json` or `data/`, and do not
verify a real provider's tool choices or wording.
