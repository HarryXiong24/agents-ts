# Version Learning Guide (TypeScript)

English | [简体中文](VERSIONS.zh-CN.md)

## Version overview

| Version       | What was added or changed                                                     | Learning focus                                                    |
| ------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| V1            | Console chat, time/calculator tools and a minimal ReAct loop                  | Model/tool nodes, conditional edges, message history              |
| V2            | Three-field todos with save/update/delete tools                               | Tool schemas, validation, persistent business data                |
| V3            | SQLite todo storage; graph assembly and prompt templates in their own modules | SQL CRUD, transactions, module boundaries                         |
| V4            | SQLite checkpoints, conversation menu, resume after failure                   | Messages reducer, checkpointer, `thread_id`                       |
| V5            | Rolling summaries and local configuration                                     | Context compression, complete turns, `RemoveMessage`              |
| V6            | Tool-history reducer, history lookups, `agent/` package                       | Partial State updates, `ToolRuntime`, model access to State       |
| V7            | Tool observation, human approval, per-call checkpointed tasks                 | Wrapper composition, `interrupt`, `Command({ resume })`, `task()` |
| V8            | Structured todo drafts and business validation                                | JSON output versus local validation, separate draft data          |
| V9            | Per-turn model/tool limits and error classification                           | State counters, message pairing, known versus operational errors  |
| V10           | MCP servers in the existing graph                                             | Protocol versus tools, resource lifetime, external errors         |
| V11 (current) | Local skills with progressive disclosure                                      | Fixed registry versus State, artifacts, reducers, model context   |

The version boundaries follow the Python learning guide of
`src/agent_apps/todo_list_assistant_agent` in the `agents` repository. This
TypeScript port was written directly at **version 11**: there are no separate
runnable folders for earlier versions. Each section below names the building
blocks a version adds and where they live in the current TypeScript source, so you
can read the code in the same order the Python application grew.

Diagrams show components and data flow. Graph nodes are labelled "node"; helper
functions, tools, reducers, State fields and storage are not nodes. Versions 1-4
have a model node and a tools node, version 5 adds a summarize node, and version 8
adds a draft node. Version 7 adds wrappers inside the tools node without new nodes.

## Version 1: console chat and minimal ReAct

**Goal.** Understand the smallest agent loop: the model either answers or requests
tools, and tool results go back to the model.

**Building blocks.** `agent/tools/time.ts`, `agent/tools/calculator.ts`,
`agent/nodes/model.ts` (`ModelNode`, `routeAfterModel`), `agent/graph.ts`,
`console.ts`.

```mermaid
flowchart LR
  U[Console input] --> M[model node]
  M -->|tool_calls| T[tools node]
  T --> M
  M -->|plain reply| E[END]
```

**Reading order.** A tool definition (`tool()` with a zod schema and description) →
`model.bindTools(tools)` in `graph.ts` → `routeAfterModel` → `addConditionalEdges`.

**Exercises.** Ask for a two-step calculation and watch both tool lines. Ask "What
time is it?". Remove a tool from `createTools()` and see the model stop using it.

**Verification.** `npm run test:agent` covers the loop with a fake model; the
printed `Tool:` lines show which tools actually ran.

## Version 2: todos and save/delete tools

**Goal.** Give the agent business data with exactly three fields and tools whose
schemas the model must follow.

**Building blocks.** `agent/tools/todos.ts` (`save_todo`, `delete_todo`,
`list_todos`), `agent/errors.ts`, validation in `agent/memory.ts`.

```mermaid
flowchart LR
  M[model node] -->|save_todo / delete_todo| T[tools node]
  T --> V[validateTodo] --> S[(todo storage)]
  T --> M
```

**Reading order.** The zod schema of `save_todo` (`minutes: z.int()`) → the tool
description → `validateTodo()`/`validateTodoKey()`.

**Exercises.** Save the same name and date twice with different durations; save a
different date. Try a fractional duration and read the tool error.

**Verification.** `storage-and-config.test.ts` checks upserts, deletes and the
separation of `InputTypeError` from `InputValueError`.

## Version 3: SQLite storage and module boundaries

**Goal.** Replace file persistence with SQLite and give graph assembly and prompts
their own modules.

**Building blocks.** `TodoStore` in `agent/memory.ts` (one connection and one
transaction per operation, `CHECK` constraints, `ON CONFLICT ... DO UPDATE`),
`agent/prompts.ts`, `agent/prompt-templates/`, `agent/graph.ts`.

```mermaid
flowchart LR
  M[model node] --> P[buildSystemPrompt] --> L[TodoStore.loadTodos]
  T[tools node] --> W[TodoStore.saveTodo / deleteTodo]
  L & W --> DB[(data/todos.sqlite)]
```

**Reading order.** `TodoStore.connect()` → `saveTodo()` → `buildSystemPrompt()` →
`todo-list-prompt.md`.

**Exercises.** Open `data/todos.sqlite` with `sqlite3` and inspect the table. Change
the template text and confirm only the model's context changes.

**Verification.** Storage tests run against a temporary database file.

## Version 4: persistent conversations

**Goal.** Save each conversation by `thread_id`, list conversations on startup and
resume an interrupted turn.

**Building blocks.** `SqliteSaver` in `main.ts`, `agent/checkpoints.ts`
(`listThreads`), `selectThread()` and `chat()` in `console.ts`, the messages
reducer in `agent/state.ts`.

```mermaid
flowchart LR
  C[console menu] -->|thread_id| G[compiled graph]
  G <--> CP[(data/todo_checkpoints.sqlite)]
  C -->|getState().next| R[resume unfinished turn]
```

**Reading order.** `main()` → `listThreads()` → `selectThread()` → `chat()`, where
`graph.getState(config).next` decides between a resume and a new input.

**Exercises.** Create two conversations and switch between them. Stop the process
during a model call and restart: the console resumes the turn.

**Verification.** `approval-and-console.test.ts` resumes a turn after a provider
failure using the same checkpoint file.

## Version 5: rolling summaries

**Goal.** Keep context bounded by summarizing complete older turns.

**Building blocks.** `agent/nodes/summarize.ts` (`SummarizeNode`,
`olderMessagesToSummarize`, `summarizeConversation`), `summary` in State,
`summaryTriggerTokens`/`summaryKeepTurns` in `config/agent.ts`.

```mermaid
flowchart LR
  S[START] --> Z[summarize node] --> M[model node]
  Z -->|summary + RemoveMessage| ST[(State)]
```

**Reading order.** `estimateHistoryTokens` → `olderMessagesToSummarize` (never splits
a tool call from its result) → the update `{ summary, messages: removals }`.

**Exercises.** Lower `summaryTriggerTokens` and chat until the console prints
"Context: Earlier conversation summarized". Inspect which messages remain.

**Verification.** `graph.test.ts` checks the summary text, kept turns, pairing rules
and that an empty summary keeps the original messages.

## Version 6: State updates and tool history

**Goal.** Add a custom reducer and let a tool read State.

**Building blocks.** `ToolCallRecord`, `addToolHistory` and the `tool_history`
`ReducedValue` in `agent/state.ts`; records built in `ToolsNode.tools()`;
`agent/tools/history.ts` reading `runtime.state`.

```mermaid
flowchart LR
  T[tools node] -->|"{ tool_history: newRecords }"| R[addToolHistory reducer]
  R --> ST[(State)]
  H[get_tool_history] -->|runtime.state| ST
```

**Reading order.** `addToolHistory` → the records loop in `tools()` →
`getToolHistory` and its `ToolRuntime` argument.

**Exercises.** Run a few tools, then ask which tools ran. Call another tool in the
same batch as `get_tool_history` and see that its record appears only later.

**Verification.** `graph.test.ts` checks recorded names and that history lookups are
not recorded.

## Version 7: tool middleware and human approval

**Goal.** Observe every tool execution, pause protected calls for a human, and make
each call a durable checkpointed task.

**Building blocks.** `agent/middleware/approval.ts` (`interrupt()`),
`agent/middleware/tool-execution.ts` (`observeToolCall`, `handleToolError`),
`agent/middleware/index.ts` (approval outside observation), `task("execute_tool")`
and `runTool()` in `agent/nodes/tools.ts`, `reviewApprovals()` in `console.ts`.

```mermaid
flowchart LR
  T[tools node] --> K["task execute_tool (per call)"]
  K --> A[approveToolCall] -->|interrupt| C[console y/n]
  C -->|"Command({ resume })"| A
  A --> O[observeToolCall] --> R[runTool]
```

**Reading order.** `toolCallMiddleware` → `approveToolCall` → `observeToolCall` →
`runTool` → `executeToolCall` → the `task` in the `ToolsNode` constructor.

**Exercises.** Delete a todo and reject, then approve. Put a save and a delete in one
batch, approve after restarting, and confirm the save ran only once.

**Verification.** `approval-and-console.test.ts` covers approve/reject, checkpoint
replay of completed calls, invalid resume values and pending approvals across
console sessions.

## Version 8: structured todo drafts

**Goal.** Separate model-generated proposals from saved data, with local validation.

**Building blocks.** `agent/schemas.ts` (`TodoDraftRequest`, `TodoDraft`),
`agent/tools/draft.ts` (content and artifact), `agent/nodes/draft.ts`
(`generateDraft`, `validateDraft`, `DraftNode`), `routeAfterTools`.

```mermaid
flowchart LR
  M[model node] -->|generate_todo_draft alone| T[tools node]
  T -->|artifact: request| D[draft node]
  D -->|JSON mode + zod + validateDraft| ST["State.todo_draft"]
  D --> E[END with one reply]
```

**Reading order.** The draft tool's artifact → `routeAfterTools` → `generateDraft`
→ `validateDraft` → the fixed reply text.

**Exercises.** Ask for a draft, then ask to save it. Ask for an impossible budget
and read the failure reply.

**Verification.** `graph.test.ts` checks a valid draft, an over-budget candidate,
malformed JSON, JSON mode on the draft call only, and that nothing is saved.

## Version 9: call limits and error handling

**Goal.** Bound each user turn and classify errors.

**Building blocks.** `model_calls_this_turn` and `tool_calls_this_turn` in State;
the limit checks in `ModelNode.model` and `ToolsNode.tools`; `handleToolError`;
`reportFailure()` and `describeApiError()` in `console.ts`; `maxRetries` in
`config/model.ts`.

```mermaid
flowchart LR
  M[model node] -->|limit reached| F[fixed reply] --> E[END]
  T[tools node] -->|batch over budget| X[error ToolMessages + fixed reply] --> E
```

**Reading order.** The counter reset in `chat()` → `ModelNode.model` →
`ToolsNode.tools` → `handleToolError` → `reportFailure`.

**Exercises.** Lower `maxToolCallsPerTurn` to 1 and ask for two saves. Point
`GROQ_BASE_URL` at a closed port to see a connection message.

**Verification.** `graph.test.ts` checks both limits and that storage failures
propagate instead of becoming tool results.

## Version 10: MCP tools

**Goal.** Use tools from external MCP servers in the same graph, with the same
approval and limits.

**Building blocks.** `config/mcp.ts` (schema, `${NAME}` substitution,
`serverConnection`), `agent/mcp.ts` (`McpConnections`, `resultToText`,
`McpServerError`, `McpToolError`), `mcp-servers/pomodoro.ts`, startup in `main.ts`.

```mermaid
flowchart LR
  CFG[mcp.json + .env] --> MC[McpConnections.open]
  MC -->|stdio / streamable HTTP| S[MCP servers]
  MC -->|"server_tool wrappers"| G[graph tools]
  G --> A[approval unless require_approval false]
```

**Reading order.** `parseMcpConfig` → `McpConnections.open` → `wrapRemoteTool` →
the approval check for `metadata.mcp_server` → `connections.close()` in `main.ts`.

**Exercises.** Copy `mcp.example.json` to `mcp.json` and ask for a pomodoro plan.
Set `require_approval` to `true` and approve the call.

**Verification.** `skills-and-mcp.test.ts` starts the real local pomodoro server over
stdio and checks results, `isError` handling, approval and startup failures.

## Version 11: skills and progressive disclosure

**Goal.** Ship reusable playbooks without loading their full text into every call.

**Building blocks.** `agent/skills.ts` (loading and validation),
`buildSkillsPrompt` in `agent/prompts.ts`, `agent/tools/skills.ts` (`load_skill`
artifact, `read_skill_file`), the `active_skills` reducer, the activation update in
`ToolsNode.tools`, the catalog in `ModelNode.model`.

```mermaid
flowchart LR
  REG[skills registry at startup] --> M[model node: catalog + active instructions]
  M -->|load_skill alone| T[tools node]
  T -->|"artifact skill_name"| R[active_skills reducer]
  R --> M
```

**Reading order.** `loadSkills` → `buildSkillsPrompt` → `load_skill` → the `loaded`
names in `tools()` → `addActiveSkills` → `read_skill_file`.

**Exercises.** Ask for a study plan and watch `load_skill`, `read_skill_file` and
`generate_todo_draft` run in order. Add a third skill and see it in the catalog.

**Verification.** `skills-and-mcp.test.ts` checks malformed skills, disclosure before
and after loading, the reference lookup rule and mixed-batch rejection.

## Recording future versions

Append a row to the overview table and a section with the same parts: goal,
building blocks, diagram, reading order, exercises and verification. Keep the
English and Chinese guides in step.
