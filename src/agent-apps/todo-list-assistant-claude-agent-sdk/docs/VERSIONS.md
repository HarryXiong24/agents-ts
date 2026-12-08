# Version Learning Guide

English | [简体中文](VERSIONS.zh-CN.md) · [Usage](../README.md)

## Version overview

This application rebuilds every feature of the Python
`src/agent_apps/todo_list_assistant_agent` (the hand-built LangGraph todo
assistant) with the Claude Agent SDK and a Groq model, following that
application's learning path version by version. The last column says what Claude
Code already provides for that version; everything else is application code.

| Version       | What is added (same as the Python learning path)                              | Learning focus here                            | Built into Claude Code                                                                                                                                                                                             |
| ------------- | ----------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| V1            | Console chat, time/calculator tools, minimal ReAct loop                       | SDK session and in-process tools               | The ReAct loop, tool dispatch and in-session message history                                                                                                                                                       |
| V2            | Three-field study plans, save/update/delete tools, a JSON file                | Fresh data without rebuilding the prompt       | The `UserPromptSubmit` hook event; storage and tools are app code                                                                                                                                                  |
| V3            | SQLite study plan storage (module boundaries already in place)                | Tables, transactions and connections           | Nothing: storage is application code                                                                                                                                                                               |
| V4            | Saved conversations, a conversation menu, carrying on after a failure         | Sessions instead of checkpoints                | Session transcripts, `resume`, `sessionId`/`title`, `listSessions`; no automatic continuation of a failed turn                                                                                                     |
| V5            | Rolling summaries of older turns; todos instead of study plans, fresh storage | App-triggered compaction                       | Compaction: `/compact`, the summary request, history rewrite, `compact_boundary`, resume from the summary; the 500-token threshold is app code                                                                     |
| V6            | Tool execution history and a history lookup tool                              | Hooks as the place to observe tools            | `PostToolUse` / `PostToolUseFailure` hook events with the result or error; records and their storage are app code                                                                                                  |
| V7            | Tool observation and human approval                                           | Permission order and in-turn approval          | `canUseTool` permission callback, which Claude Code calls for undecided calls and waits for; the prompt, the observer and refusal records are app code                                                             |
| V8            | Structured todo drafts with business validation                               | Structured output versus local validation      | `outputFormat` JSON Schema output on a separate query, checked by Claude Code; `claude/endTurn` on a tool result; business checks, the draft store and the batch rule are app code                                 |
| V9            | Per-turn model/tool limits, error classification, SDK retries                 | Bounds the CLI owns versus bounds the app owns | `maxTurns` (a model-request limit with an `error_max_turns` result) and request retries with the failed status; the tool-call quota, error classes and console advice are app code                                 |
| V10           | MCP servers from a local `mcp.json`                                           | Handing MCP connections to Claude Code         | Claude Code is the MCP client (stdio and HTTP): it starts the servers, lists and calls their tools; `mcp.json`, the startup check, allowlists, approval and the tool budget are app code                           |
| V11 (current) | Skills with progressive disclosure                                            | Native skill discovery                         | Claude Code lists skills, loads them with its `Skill` tool from a local plugin, and keeps them across summaries; checking `skills/`, the plugin, `read_skill_file`, active skills and the batch rules are app code |

Each version was built only when the user asked for it. Every row is implemented,
and its "built in" note was checked when the version was built.

The running code is **version 11**. Code, prompts, tool descriptions and terminal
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
3. Read `ClaudeSession`: the input queue (`AsyncQueue` in `utils/async-queue.ts`),
   `runTurn()` and `close()`.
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

## Version 2: save and delete study plans in a file

### Learning goal

Follow information from the conversation into a file, through a restart, and back
to the model. The Python version rebuilds its system prompt from the file before
every model call. Claude Code builds its own model requests and its system prompt
is fixed for the session, so this version learns the two places where an
application can still put fresh data in front of the model: a `UserPromptSubmit`
hook when each input arrives, and the tool result after each change.

The data is the same as Python version 2: a list of study plans with exactly three
fields, `project`, `minutes` and `date`, saved by `save_study_plan` and removed by
`delete_study_plan`. The Python application renames plans to todos in version 5;
this application follows it there.

### Component diagram

Orange parts are new. Claude Code's loop and the V1 tools are unchanged.

```mermaid
flowchart TD
    A[Console input] -->|one user message| B[ClaudeSession]
    B --> C["Claude Code CLI (built in): ReAct loop + message history"]
    C -->|"input arrives: UserPromptSubmit (built-in hook event)"| K[New: plansContextHook]
    P[New: data/study_plans.json] -->|loadPlans| K
    T[New: study-plans-prompt.md] --> K
    K -->|additionalContext: current plans| C
    C -->|POST /v1/messages| D[Groq bridge] --> E[Groq model]
    C -->|tool call| F[In-process MCP server]
    F --> G[get_current_time / calculate]
    F --> S[New: save_study_plan]
    F --> X[New: delete_study_plan]
    S -->|savePlan adds or updates| P
    X -->|deletePlan matches project and date| P
    S -->|result + all plans after the change| C
    X -->|result + all plans after the change| C
    C -->|result message| H[Print answer]
    H -->|next input, same process| A
    classDef added fill:#fff3df,stroke:#c76a00,stroke-width:2px;
    class K,P,T,S,X added;
```

### Built into Claude Code and application code

| Part                                                            | Who provides it                                                     |
| --------------------------------------------------------------- | ------------------------------------------------------------------- |
| Calling the new tools and returning their results to the model  | Built in: the same loop as V1                                       |
| Running a callback when an input arrives and adding its context | Built in: the `UserPromptSubmit` hook event and `additionalContext` |
| The plan file, validation, saving, deleting and the list text   | Application code                                                    |
| Fresh plans in front of the model before each model call        | Not available: the system prompt is fixed for the session           |

In the runtime test, Claude Code also added its own context next to the first
input: an environment block (working directory, platform) and today's date.

### Building blocks

| Block           | Location                                                    | What to understand                                                                          |
| --------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Plan storage    | `agent/memory.ts`                                           | `loadPlans()`, `savePlan()`, `deletePlan()`; validation; replace the file in one step       |
| Plan tools      | `createPlanTools()` in `agent/tools/plans.ts`               | Tool contracts; input and file errors become failed results; results list all plans         |
| Tool server     | `createToolServer(plansFile)` in `agent/tools/index.ts`     | Returns the server and the `mcp__todo__…` names that `allowedTools` pre-approves            |
| Plan context    | `plansContextHook()` / `plansContext()` in `agent/hooks.ts` | Reads the file again for each input; a damaged file becomes an explanation, not a crash     |
| Prompts         | `prompt-templates/`, `formatPlans()` in `agent/prompts.ts`  | Plan rules in the system prompt; `study-plans-prompt.md` fills `{plans}` with the JSON list |
| Configuration   | `plansFile()` in `config/app.ts`                            | `data/study_plans.json`, ignored by Git                                                     |
| Session options | `buildOptions()` in `agent/runtime.ts`                      | `hooks: { UserPromptSubmit: [...] }`                                                        |

### From the Python version to this one

| Python `todo_list_assistant_agent` V2                                       | Here                                                                                       |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `call_model()` loads plans and rebuilds the system prompt before every call | The hook adds the list when an input arrives; save/delete results carry it for later calls |
| `study_plans_prompt.md` with `{plans}`, inside the system prompt            | `study-plans-prompt.md` with `{plans}`, in the hook context and in tool results            |
| `@tool` `save_study_plan` / `delete_study_plan`, `StrictInt` minutes        | `tool()` with the same names and contracts; `z.number().int()` for minutes                 |
| `memory.py`: `load_plans()`, `save_plan()`, `delete_plan()`                 | `agent/memory.ts`: `loadPlans()`, `savePlan()`, `deletePlan()` with the same rules         |
| A `Lock` around read/modify/write; `NamedTemporaryFile` then replace        | No lock: each operation is synchronous; a temporary file is renamed over the original      |
| Adding tools to `TOOLS` reused the tool node and edges                      | Adding tools to `createToolServer()` reused Claude Code's loop                             |

One intentional difference: Python replaces the plan section of the system prompt
on every call, so the model sees one list. Here each input adds a new list to the
conversation and older lists stay in the history; the prompt tells the model that
the most recent list is the saved state. Each input therefore costs the tokens of
one list.

### Reading order

The JSON storage below is historical: version 3 replaces it with SQLite and renames
`plansFile()` to `plansDatabase()`. Use version 3's reading order for today's
`agent/memory.ts`.

1. `agent/memory.ts`: the three fields, validation, `loadPlans()`, `savePlan()`,
   `deletePlan()` and `writePlans()`.
2. `agent/tools/plans.ts`, then `createToolServer()` in `agent/tools/index.ts`.
3. The two Markdown templates, then `formatPlans()` in `agent/prompts.ts`.
4. `agent/hooks.ts`, then the `hooks` line in `buildOptions()`.
5. Follow saving, reading after a restart and deletion below.

### Saving flow

```text
User: Save a 60-minute Python plan for 2026-10-29.
    -> UserPromptSubmit hook adds the current list (for example [])
    -> save_study_plan(project="Python", minutes=60, date="2026-10-29")
    -> savePlan() validates, updates the list and replaces the file
    -> The tool result confirms the save and lists all plans
    -> Claude Code sends that result to the model, which answers
```

### Reading after a restart

```text
Restart: a new Claude Code process with an empty conversation
    -> User: What study plans do I have?
    -> The hook reads data/study_plans.json and adds the list to this input
    -> The model answers from the list, or uses the calculator for totals
```

### Deletion flow

```text
User: Delete the Python plan for 2026-10-29.
    -> delete_study_plan(project="Python", date="2026-10-29")
    -> deletePlan() validates the key and removes only the matching plan
    -> The result confirms it, or says nothing matched, and lists all plans
```

A missing plan returns "not found" without creating or rewriting the file. Deleting
the last plan writes `[]`. A file that is not a valid list is reported and left
unchanged, and a failed write keeps the previous file.

### Exercises

1. Start without a plan file; chat and use the V1 tools as before.
2. Save Python, 60 minutes, 2026-10-29, and check `data/study_plans.json` has
   exactly three fields.
3. Add English on that date and Python on another date; all three remain.
4. Update the first Python plan to 1.5 hours; only its minutes change (90).
5. Restart and ask for all saved plans.
6. Ask to save a plan without a duration or date; the assistant should ask.
   Relative dates need the time tool.
7. Delete the first Python plan, then delete it again and observe "not found".
8. While the chat runs, edit `data/study_plans.json` by hand and ask again: the
   hook reads the file for every input.
9. Replace the file content with `oops` and ask; the assistant explains that the
   plans are unavailable and the file stays as it is.

Tool choices depend on the model. Check tool lines and the file to verify writes.

### Self-check

- Why can't this application put the plan list into the system prompt before every
  model call, as the Python version does?
- The next input gets the list from the hook anyway; why do save and delete results
  also list all plans?
- Why does `agent/memory.ts` need no lock?
- What happens to older lists in the conversation, and how does the prompt handle it?
- Why did the new tools need no change to Claude Code's loop?

### Verification

- `tests/v2.test.ts` (9 tests): empty start, adding and updating by project and
  date, deleting only the match, no file for a missed delete, `[]` after the last
  delete, input validation, a damaged file left unchanged, tool results and tool
  lines, failed results for bad input, the hook's output, re-reading the file for
  each input, and the hook registration.
- `tests/runtime.test.ts` (opt-in, second test): the real Claude Code CLI saves a
  plan through the in-process tool and the file holds it; the first input carries
  the empty list from the hook; the tool result reaches the model with the list; the
  second input carries the list read from the file again.
- One live check with the real Groq key on 2026-12-03, in a temporary data
  directory: four inputs saved Python (60 minutes), saved English given as 1.5 hours
  (stored as 90), listed both with a total of 150 minutes, and deleted Python; the
  file ended with only English. The model added 60 + 90 itself instead of calling
  the calculator. The last two inputs took 14 s and 21 s; the cause was not
  investigated.
- `npm run check` passes (76 tests; the 2 runtime tests are opt-in).

## Version 3: SQLite storage

### Learning goal and scope

Replace the JSON file with a SQLite database through `better-sqlite3`. Learn
tables, parameters, transactions and connections while keeping the same four tools,
the same three plan fields, the same save/update/delete behavior, and the same way
plans reach the model (the hook and tool results from version 2).

The change is inside `agent/memory.ts`: its three public functions keep their names
and results. There is no database server or ORM. The file is
`data/study_plans.sqlite`; the old `data/study_plans.json` is ignored.

Python version 3 also split graph construction out of `main.py` and renamed the
Markdown folder to `prompt_templates/`. Those boundaries existed here from version 1
(`agent/runtime.ts`, `agent/prompt-templates/`), so nothing moves.

### Component diagram

Orange parts replace the storage implementation. Nothing else changes: Claude
Code's loop, the hook, the tools and the prompts are the same as in version 2.

```mermaid
flowchart TD
    A[Console input] -->|one user message| B[ClaudeSession]
    B --> C["Claude Code CLI (built in): ReAct loop + message history"]
    C -->|UserPromptSubmit| K[plansContextHook]
    K -->|loadPlans| R[Replaced: SELECT ... ORDER BY rowid]
    DB[(Replaced: data/study_plans.sqlite)] --> R
    K -->|additionalContext: current plans| C
    C -->|tool call| F[In-process MCP server]
    F --> S[save_study_plan]
    F --> X[delete_study_plan]
    S -->|savePlan| W[Replaced: INSERT ... ON CONFLICT DO UPDATE]
    X -->|deletePlan| D[Replaced: DELETE WHERE project = ? AND date = ?]
    W --> DB
    D --> DB
    S -->|result + all plans| C
    X -->|result + all plans| C
    C -->|POST /v1/messages| G[Groq bridge] --> M[Groq model]
    C -->|result message| H[Print answer]
    classDef changed fill:#fff3df,stroke:#c76a00,stroke-width:2px;
    class DB,R,W,D changed;
```

### Built into Claude Code and application code

| Part                                              | Who provides it                                      |
| ------------------------------------------------- | ---------------------------------------------------- |
| The plan table, SQL, transactions and connections | Application code                                     |
| Business storage of any kind                      | Not available: Claude Code stores only its own files |
| Everything from versions 1 and 2                  | Unchanged                                            |

### Table: exactly three business fields

```sql
CREATE TABLE IF NOT EXISTS study_plans (
  project TEXT NOT NULL CHECK (length(trim(project)) > 0),
  minutes INTEGER NOT NULL
    CHECK (typeof(minutes) = 'integer' AND minutes BETWEEN 1 AND 1440),
  date TEXT NOT NULL,
  PRIMARY KEY (project, date)
);
```

The composite primary key allows one plan per project and date. The `CHECK` rules
repeat the application's validation in SQL, so even a write that bypasses
`agent/memory.ts` cannot store a blank project or a duration outside 1–1440. The
TypeScript validation still trims projects and checks integer minutes and real
dates; saving and loading use the full validation, deletion only the key.
`better-sqlite3` binds a whole JavaScript number as an SQL integer, which is why the
`typeof(minutes) = 'integer'` check accepts 60 and rejects 1.5.

`ORDER BY rowid` keeps the order in which plans were first saved, also after an
update. `rowid` is SQLite's internal row number, not a business field.

### Same interface, new operations

| Capability | Function                                     | SQL                                                | Result                          |
| ---------- | -------------------------------------------- | -------------------------------------------------- | ------------------------------- |
| Create     | `savePlan(database, project, minutes, date)` | `INSERT`                                           | The saved three-field plan      |
| Update     | The same `savePlan(...)`                     | `ON CONFLICT(project, date) DO UPDATE SET minutes` | Other plans are kept            |
| Read       | `loadPlans(database)`                        | `SELECT project, minutes, date ORDER BY rowid`     | The full list                   |
| Delete     | `deletePlan(database, project, date)`        | `DELETE WHERE project = ? AND date = ?`            | `true`, or `false` when missing |

User values are always bound as `?` parameters, never pasted into SQL text.

### Connections, transactions and errors

- `withDatabase()` opens a new connection for every operation, creates the table on
  first use, runs the work inside `db.transaction(...)` (commit on return, rollback
  on an error) and closes the connection in `finally`. No connection stays open
  between tool calls or inputs.
- `timeout: 5000` lets a connection wait for another process's write lock instead
  of failing at once.
- The temporary-file replacement from version 2 is gone. Version 2 needed no lock
  because each JSON operation was synchronous inside one process; SQLite's
  transactions also cover other processes writing the same file.
- A database that cannot be opened, read or written raises `PlanStorageError`. The
  tools return it to the model as a failed result, and the hook tells the model the
  plans are unavailable, exactly as with a damaged JSON file before.
- An empty database returns `[]`; deleting the last plan leaves an empty table.

### Start with an empty database

Version 3 does not import old data. `CREATE TABLE IF NOT EXISTS` prepares an empty
table on first use; `data/study_plans.json` is never read, even when it is valid,
and there is no migration or schema-version table. Later starts reuse the table.

### From the Python version to this one

| Python `todo_list_assistant_agent` V3                                     | Here                                                               |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Standard `sqlite3`, `data/study_plans.sqlite`                             | `better-sqlite3` (synchronous), `data/study_plans.sqlite`          |
| `_connect()`: `@contextmanager`, `with connection`, `closing()`           | `withDatabase()`: `db.transaction(...)`, `close()` in `finally`    |
| The same table, `CHECK` rules, composite key, UPSERT and `ORDER BY rowid` | The same                                                           |
| The console handles `sqlite3.Error`                                       | `SqliteError` becomes `PlanStorageError`; tools and hook report it |
| `graph.py` split from `main.py`; `prompts/` renamed `prompt_templates/`   | Already separate since version 1; nothing moves                    |

### Changed files

| File                                                                                            | Change                                                                |
| ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `agent/memory.ts`                                                                               | SQLite table, `withDatabase()`, the same three public functions       |
| `config/app.ts`                                                                                 | `plansFile()` (JSON) becomes `plansDatabase()` (`study_plans.sqlite`) |
| `agent/tools/plans.ts`, `agent/hooks.ts`, `agent/tools/index.ts`, `agent/runtime.ts`, `main.ts` | Take the database path; behavior unchanged                            |
| `tests/v2.test.ts`                                                                              | The same rules, now checked against SQLite                            |
| `tests/v3.test.ts`                                                                              | New SQLite checks (below)                                             |

### Reading order

1. `CREATE_TABLE` in `agent/memory.ts`: columns, `CHECK` rules, the composite key.
2. `withDatabase()`: one connection per operation, the transaction, `close()`.
3. `loadPlans()` (`SELECT`), `savePlan()` (UPSERT), `deletePlan()` (`DELETE` and
   `changes`).
4. Confirm that `agent/tools/plans.ts` and `agent/hooks.ts` only changed the name of
   the path they pass on.

### Exercises

1. Start with no database; save a plan and open `data/study_plans.sqlite` with the
   `sqlite3` command-line tool: `.schema study_plans`, then `SELECT * FROM study_plans;`.
2. Save the same project and date twice with different minutes; check one row.
3. While the chat runs, insert a row from the `sqlite3` tool and ask for your plans:
   the hook queries the database for every input.
4. Try `INSERT INTO study_plans VALUES ('Python', 0, '2026-10-29');` in the `sqlite3`
   tool and read the `CHECK` error.
5. Save a project named `Bob's "SQL"` and delete it again.
6. Put a JSON plan list in `data/study_plans.json` and restart: it is ignored.

### Self-check

- What does the composite primary key guarantee that the JSON version had to check
  in code?
- Why do the tools, the hook and the prompts not change?
- Why are values bound as parameters?
- What happens to a plan saved by another process while a chat is running?
- Why does every operation open and close its own connection?

### Verification

- `tests/v3.test.ts` (8 tests): the table's three columns and composite key; `CHECK`
  and `UNIQUE` errors for direct SQL writes; a project containing quotes and SQL
  text stored as text; data kept across connections with no journal left behind; a
  failed write rolled back with existing plans kept; a file that is not a database
  reported, returned as a failed tool result and left unchanged; two child
  processes saving 20 plans each at the same time through `agent/memory.ts`, with
  all 41 plans present; and `data/study_plans.json` ignored, valid or not.
- `tests/v2.test.ts` (9 tests) now runs the save, update, delete, validation, tool
  and hook checks against SQLite.
- `tests/runtime.test.ts` (opt-in): the real Claude Code CLI saves a plan into the
  database and the next input carries it.
- One live check with the real Groq key on 2026-12-04, in a temporary data directory,
  with the same four inputs as version 2: the database ended with only the English
  plan (90 minutes). The third and fourth inputs again took 12 s and 29 s; the cause
  was not investigated.
- `npm run check` passes (83 tests; the 2 runtime tests are opt-in).

## Version 4: saved conversations and resuming them

### Learning goal and scope

Keep conversations across restarts, choose one from a menu at startup, and carry
on after a failed turn. The four tools, the three plan fields, the plan database
and the way plans reach the model stay the same.

Python version 4 does this with LangGraph: `MessagesState` merges messages,
`SqliteSaver` writes checkpoints to `data/checkpoints.sqlite`, and `thread_id`
picks the conversation. Claude Code needs none of that. Since version 1 it has
kept the message history itself; now it is also told to **save** that history to a
transcript file, and a later process **resumes** it by session ID. The application
adds only the menu, the naming rules and a notice about an unfinished last turn.

### Component diagram

Orange parts are new or changed. The transcript is Claude Code's file, not an
application database.

```mermaid
flowchart TD
    ENTRY[main.ts: paths first, model settings after the choice] --> L[conversations.ts: listConversations]
    TR[("New: Claude Code transcripts<br/>data/claude_home/projects/&lt;workspace&gt;/&lt;id&gt;.jsonl")] -->|listSessions| L
    L -->|"plain list of {id, title}"| MENU[console.ts: selectConversation]
    MENU -->|"saved: {resume: id}<br/>new: {sessionId, title}"| OPT[runtime.ts: buildOptions + sessionOptions]
    TR -->|getSessionMessages| FIN[conversations.ts: lastTurnFinished]
    FIN -->|unfinished notice| CHAT[console.ts: chat]
    OPT --> B[ClaudeSession]
    CHAT -->|one new input| B
    B --> C["Claude Code CLI (built in): ReAct loop + message history"]
    C <-->|"New (built in): load on resume, append every message"| TR
    C -->|UserPromptSubmit| K[plansContextHook]
    C -->|tool call| F[In-process MCP server: 4 tools]
    F --> P[(data/study_plans.sqlite: shared by every conversation)]
    K --> P
    C -->|POST /v1/messages| G[Groq bridge] --> M[Groq model]
    classDef changed fill:#fff3df,stroke:#c76a00,stroke-width:2px;
    class ENTRY,L,TR,MENU,OPT,FIN,CHAT changed;
```

### Built into Claude Code and application code

| Part                                                        | Who provides it                                                           |
| ----------------------------------------------------------- | ------------------------------------------------------------------------- |
| Writing every message to a transcript as the turn runs      | Claude Code (`persistSession: true`, under `CLAUDE_CONFIG_DIR`)           |
| Loading a saved conversation into a new process             | Claude Code (`resume: <session id>`)                                      |
| Naming a new session and choosing its ID                    | Claude Code options `title` and `sessionId`; the name comes from the user |
| Listing sessions and reading their messages without a model | SDK functions `listSessions()` and `getSessionMessages()`                 |
| The menu, name rules, "unfinished last turn" check          | Application code (`console.ts`, `agent/conversations.ts`)                 |
| Continuing an unfinished turn by itself                     | Not available: the next user input continues it (see below)               |

### What changed from version 3

| File                                        | Change                                                                                                                                               |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent/conversations.ts`                    | New: `listConversations()`, `newConversation()`, `sessionOptions()`, `endsWithAnswer()`, `lastTurnFinished()`                                        |
| `console.ts`                                | New `selectConversation()`; `chat()` names the conversation and reports an unfinished turn                                                           |
| `agent/runtime.ts`                          | `buildOptions()` takes the selection; `persistSession: false` becomes `sessionOptions(...)`; a failed model request reports Claude Code's error text |
| `config/app.ts`                             | `loadPaths()` and `DataPaths` (no key needed); `prepareDirectories()` also sets this process's `CLAUDE_CONFIG_DIR`                                   |
| `main.ts`                                   | Menu first, then model settings, bridge and session                                                                                                  |
| `agent/prompt-templates/system-prompt.md`   | Conversation history is saved per conversation; plans are shared                                                                                     |
| `agent/runtime-per-turn.ts`                 | The reference class resumes after its first input instead of passing `sessionId` again                                                               |
| `tests/v4.test.ts`, `tests/runtime.test.ts` | New checks (see Verification)                                                                                                                        |

### Follow one start through the code

1. `main.ts` loads only `loadPaths()` and calls `prepareDirectories()`, which also
   sets `process.env.CLAUDE_CONFIG_DIR`. The SDK's session functions run inside
   this process and read that variable; the CLI subprocess gets the same path
   through `options.env`.
2. `listConversations(workspace)` calls `listSessions({ dir, includeWorktrees: false })`.
   Transcripts are grouped by the CLI's working directory (`data/workspace`), so
   only this app's sessions appear. Each becomes `{ id, title }`, most recently
   used first. No model is created and no key is read.
3. `selectConversation()` prints the list. A number picks a saved conversation; `0`
   asks for a new name (trimmed, case-sensitive, not blank, not already listed);
   `exit`/`quit` leaves. Menu numbers are positions, not IDs.
4. Only now `loadConfig()` reads the Groq key. For a saved conversation,
   `lastTurnFinished()` reads its messages.
5. `buildOptions(..., selection)` adds `sessionOptions(selection)`:
   - new: `{ persistSession: true, sessionId: <uuid>, title: <name> }`;
   - saved: `{ persistSession: true, resume: <id> }` (`resume` cannot be combined
     with `sessionId`).
6. Claude Code creates or loads the transcript and appends every message to it
   while the turn runs. The console still sends only the new input.
7. `session.close()` ends the input stream and waits for the CLI to exit, so it can
   finish writing.

A session's ID is a UUID; the name is its title. Python's `thread_id` is the name
itself. Claude Code creates the transcript at the first input, so a new name that
is chosen and then left without any input is not listed next time.

### Two stores, two purposes

| File                                               | Contents                                                                            | Owner and scope                               |
| -------------------------------------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------- |
| `data/claude_home/projects/<workspace>/<id>.jsonl` | Every message: inputs, hook context, tool calls and results, answers, error notices | Claude Code; one file per conversation        |
| `data/study_plans.sqlite`                          | `project`, `minutes`, `date`                                                        | The application; shared by every conversation |

Another conversation sees the saved plans (the hook reads them for every input) but
not this conversation's messages. Both are under the Git-ignored `data/`.

### Failed or interrupted turns

A transcript is written message by message, not at step boundaries. When a model
request fails after a tool has run, the transcript already holds the user input,
the tool request and its result, followed by Claude Code's own error message
(`model: "<synthetic>"`). The result message reports `subtype: "success"` with
`is_error: true` and the error as its text; `runTurn()` turns that into
`TurnFailed("API Error: ...")`. The console prints it and ends the chat, as Python
version 4 does.

On the next start the menu still lists the conversation, and `lastTurnFinished()`
sees that the last saved message is not a final answer (`stop_reason: "end_turn"`),
so the chat says the last turn did not finish. **Claude Code does not continue the
turn by itself**: there is no equivalent of `graph.invoke(None, config)`, because a
transcript is a list of messages rather than a pending graph step. The next user
input continues it. Claude Code sends the saved tool result again and leaves out its
own error message. The tool is not run again; the plan saved before the failure
stays saved.

As in Python, plan writes and the transcript are separate. A plan write is not
rolled back by a later model failure, and a tool interrupted before its result was
saved may run again if the model asks for it. Use one conversation in one process at
a time.

### From the Python version to this one

| Python `todo_list_assistant_agent` V4                                    | Here                                                                         |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| `MessagesState` merges new messages into saved state                     | Claude Code keeps the history itself (since V1)                              |
| `SqliteSaver` + `data/checkpoints.sqlite`                                | Claude Code's JSONL transcripts under `data/claude_home`                     |
| `thread_id` = the conversation name                                      | Session ID (UUID) + `title`                                                  |
| `checkpoints.list_threads()` reads distinct IDs from SQL                 | `listConversations()` calls `listSessions()`                                 |
| `select_thread(threads)` in `console.py`                                 | `selectConversation(conversations)` in `console.ts`, same rules and messages |
| Saver lifetime: `with SqliteSaver.from_conn_string(...)`                 | No connection: `close()` lets the CLI finish writing                         |
| `get_state(config).next` and `invoke(None, ...)` continue a pending step | `lastTurnFinished()` reports it; the next input continues it                 |
| Names sorted; menu works without a key                                   | Most recently used first; menu works without a key                           |

### Reading order

1. `agent/conversations.ts`: the module comment, then `listConversations()` and
   `sessionOptions()`.
2. `selectConversation()` in `console.ts`.
3. `run()` in `main.ts`: paths, menu, then model settings and the session.
4. `buildOptions()` in `agent/runtime.ts`: `...sessionOptions(conversation)`.
5. `endsWithAnswer()` and `lastTurnFinished()`; then `resultText()` for `is_error`.
6. The two new tests at the end of `tests/runtime.test.ts`.

### Exercises

1. Start, choose `0`, name `study-python`, say "I want to learn decorators", exit.
   Start again, pick it by number and ask what you wanted to learn.
2. Create `study-english` and check that it does not know about decorators but does
   see a plan saved in `study-python`.
3. Try a blank name, a duplicate name, `01` and `exit` in the menu.
4. Remove `GROQ_API_KEY` from `.env`: the menu still opens and `exit` works; only
   choosing a conversation reports the missing key.
5. Look under `data/claude_home/projects/` for the transcript and read a few lines.

### Self-check

- Which option makes Claude Code write a transcript, and which loads one?
- Why must `CLAUDE_CONFIG_DIR` be set both in `options.env` and in this process?
- Why is `resume` not combined with `sessionId`?
- Why does the console still send only the new input after resuming?
- What does Claude Code do with an unfinished turn, and what does LangGraph do?

### Verification

- `tests/v4.test.ts` (10 tests):
  - the menu: number selection; new names trimmed, case-sensitive, blank and
    duplicate names rejected; only plain listed numbers accepted; `exit` from the
    menu and from the name prompt;
  - session options for new and saved conversations, inside `buildOptions()`;
  - `endsWithAnswer()` for an answer, an input, a tool request, a tool result and
    Claude Code's error message;
  - the menu's data needs no key: `loadPaths()` works where `loadConfig()` fails,
    `prepareDirectories()` sets `CLAUDE_CONFIG_DIR`, and an empty directory lists
    no conversations;
  - the chat names the conversation, reports an unfinished turn, and stops after a
    failed turn with how to continue.
- `tests/runtime.test.ts` (opt-in, real Claude Code CLI with mock Groq), two new
  tests:
  - two conversations in separate processes are listed newest first with no model
    request, and a third process resumes one with its own history only;
  - a model failure after a save: `TurnFailed("API Error: 400 ...")`, the plan is
    saved, the turn is reported unfinished; after resuming, the tool result is sent
    again, the save ran once, and the turn is finished.
- One live check with the real Groq key on 2026-12-04, in a temporary data directory,
  with three processes: `study-python` saved a 45-minute Python plan and mentioned
  decorators; a new `study-english` saw the plan but knew nothing about
  decorators; the resumed `study-python` answered with both.
- `npm run check` passes (93 tests; the 4 runtime tests are opt-in).

## Version 5: rolling summaries and todo naming

### Learning goal and scope

Keep long conversations short. Once the conversation since the last summary is long
enough, older turns are replaced by a short summary before the next input goes to the
model. The same version renames study plans to **todos** and starts with fresh
storage, as Python version 5 does.

Python version 5 adds a `summarize` graph node with its own model call, its own summary
prompt and `RemoveMessage` updates. Here Claude Code already knows how to summarize a
conversation: that is **compaction**, the same mechanism behind its `/compact` command.
It writes the summary, replaces the older messages in its history and in the saved
transcript, and a resumed conversation starts from the summary. The application keeps
only the decision **when** to summarize and the extra rules **what** to keep.

Two parts of the scope:

- **Todo naming and fresh storage.** Study plans become todos: tools `save_todo` and
  `delete_todo`, the database `data/todos.sqlite` with table `todos`, the "Current
  todo list" section, and todo wording in the system prompt. Conversations move to a
  new Claude Code home, `data/todo_claude_home` (the counterpart of Python's
  `data/todo_checkpoints.sqlite`). `data/study_plans.sqlite`, `data/study_plans.json`
  and `data/claude_home` are ignored and not migrated. The three fields stay:
  `project` is the todo name, `minutes` its estimated duration, `date` its scheduled
  date. There is still no completion field, and "done" never means delete.
- **Rolling summaries.** `SUMMARY_TRIGGER_TOKENS` (default 500) in this app's `.env`.

### Component diagram

Orange parts are new or changed.

```mermaid
flowchart TD
    IN[console.ts: chat reads one input] --> SUM[summaries.ts: Summarizer.summarizeIfDue]
    TR[("Claude Code transcript<br/>data/todo_claude_home/...jsonl")] -->|getSessionMessages since the last summary| SUM
    SUM -->|"estimate ≥ SUMMARY_TRIGGER_TOKENS<br/>and ≥ 3 finished turns"| CMP["ClaudeSession.compact()<br/>/compact + summary-prompt.md"]
    CMP --> C["Claude Code CLI (built in): compaction<br/>summary request, history rewrite, compact_boundary"]
    C <-->|summary replaces older messages| TR
    SUM -->|not due| RUN[ClaudeSession.runTurn]
    CMP --> RUN
    RUN --> C
    C -->|UserPromptSubmit| K[todosContextHook: Current todo list]
    C -->|tool call| F["In-process MCP server:<br/>time, calculator, save_todo, delete_todo"]
    F --> P[(data/todos.sqlite)]
    K --> P
    C -->|POST /v1/messages| G[Groq bridge] --> M[Groq model]
    RUN -->|answer, then a Context notice if summarized| OUT[console]
    classDef changed fill:#fff3df,stroke:#c76a00,stroke-width:2px;
    class IN,SUM,CMP,TR,K,F,P,OUT changed;
```

### Built into Claude Code and application code

| Part                                                                | Who provides it                                                                     |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Asking the model for a summary of the conversation                  | Claude Code (`/compact`, with its own summary prompt)                               |
| Replacing older messages with the summary, in memory and on disk    | Claude Code (a `compact_boundary` in the transcript)                                |
| Resuming a summarized conversation from the summary                 | Claude Code (`resume` reads only the messages after the boundary)                   |
| Reporting the summary: `status` and `compact_boundary` SDK messages | Claude Code (`compact_result`, `pre_tokens`, `post_tokens`)                         |
| Hook events around a summary                                        | Claude Code (`PreCompact`, `PostCompact`; not used here)                            |
| Summarizing by itself near the context window                       | Claude Code (auto-compaction; the window cannot be set below 100,000 tokens)        |
| The 500-token threshold, the estimate and the three-turn rule       | Application code (`config/summary.ts`, `agent/summaries.ts`)                        |
| The extra summary rules                                             | Application code (`agent/prompt-templates/summary-prompt.md`, sent with `/compact`) |
| Todo naming, fresh storage, the console notice                      | Application code                                                                    |

Claude Code's automatic compaction alone cannot reproduce the Python behaviour: it starts
only near the model's context window, and `autoCompactWindow` has a minimum of
100,000 tokens. The application therefore checks its own threshold before every
input and sends `/compact` itself.

### What changed from version 4

| File                                                     | Change                                                                                                                            |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `agent/memory.ts`                                        | `TodoItem`, `loadTodos()`, `saveTodo()`, `deleteTodo()`, `TodoInputError`, `TodoStorageError`; table `todos`                      |
| `agent/tools/todos.ts` (was `plans.ts`)                  | `save_todo`, `delete_todo`, results such as `Saved todo: ..., estimated 30 minutes, scheduled for ...`                            |
| `agent/prompt-templates/todo-list-prompt.md` (renamed)   | "# Current todo list"; the list outranks earlier messages and the summary                                                         |
| `agent/prompt-templates/system-prompt.md`                | Todo wording, no completion field, summaries are history and not the source of truth                                              |
| `agent/prompt-templates/summary-prompt.md`               | New: the rules added to Claude Code's summary prompt                                                                              |
| `agent/hooks.ts`, `agent/prompts.ts`                     | `todosContext()`, `todosContextHook()`, `formatTodos()`, `SUMMARY_PROMPT`                                                         |
| `agent/summaries.ts`                                     | New: `estimateTokens()`, `savedTexts()`, `finishedTurns()`, `summaryDue()`, `Summarizer`                                          |
| `agent/runtime.ts`                                       | New `ClaudeSession.compact()`; `runTurn()` and `compact()` share one read loop                                                    |
| `config/summary.ts`, `config/app.ts`, `.env.example`     | `SUMMARY_TRIGGER_TOKENS`; `todosDatabase()` = `data/todos.sqlite`; `claudeHome()` = `data/todo_claude_home`                       |
| `console.ts`, `main.ts`                                  | Summarize before the input when due; print `Context: Earlier conversation summarized; the latest exchange kept.` after the answer |
| `tests/v5.test.ts`, `tests/runtime.test.ts`, older tests | New checks; earlier tests use the todo names                                                                                      |

### When a summary is made

Before each input `Summarizer.summarizeIfDue(session, input)`:

1. reads the saved messages with `getSessionMessages(id, { dir })`. After a summary
   this returns only the messages after the boundary, starting with the summary
   itself, so the summary counts towards the next estimate, as in Python;
2. leaves out Claude Code's records of the `/compact` command (`<command-name>`,
   `<local-command-stdout>`), which are bookkeeping;
3. estimates tokens as in LangChain's `count_tokens_approximately`: characters ÷ 4
   plus 3 per message, over user texts, answers, tool calls, tool results and the new
   input. System instructions, the todo list and tool schemas are not counted;
4. summarizes when the estimate is **at least** `SUMMARY_TRIGGER_TOKENS` and there are
   **at least three** finished turns (answers with `stop_reason: "end_turn"`), so
   there is at least one turn older than the two latest. A short conversation is never
   summarized, however long one message is.

`SUMMARY_TRIGGER_TOKENS` must be a positive integer; an explicit invalid value stops
startup. Only this app's `.env` is read.

### How the summary is made

`ClaudeSession.compact(instructions)` pushes `/compact <summary-prompt.md>` into the
same input stream as a normal input. Claude Code recognizes the command and does not
send it to the model as a question. It then:

1. sends the model one request: the whole conversation plus its own summary prompt,
   which asks for an `<analysis>` and a `<summary>` block. Our rules are appended as
   "Additional Instructions": a todo conversation rather than code, about 100–150
   tokens, the latest correction wins, todo operations only when a tool result
   supports them, current todos come from the database, no invented facts;
2. keeps only the `<summary>` block and builds a new history: the summary message, the
   **latest answer** before the summary, and a record of the command;
3. writes a `compact_boundary` to the transcript and reports `system`/`status` with
   `compact_result` and `system`/`compact_boundary` with `pre_tokens` and
   `post_tokens`. The turn ends with a `result` whose text is empty.

`compact()` reads those messages: a `compact_result: "failed"` or a missing boundary
becomes `TurnFailed`. The console then prints the failure and ends the chat, as for a
failed turn. The input was not sent, the saved messages are unchanged, and choosing the
conversation again continues from them. The summary text is not printed; after the
answer the console prints one `Context:` line.

### Differences from Python version 5

| Python `todo_list_assistant_agent` V5                          | Here                                                                                                      |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `summarize` node before `chat_model`, its own model call       | `/compact` before `runTurn()`; Claude Code makes the call                                                 |
| Own summary prompt; the summary request has no tools           | Claude Code's summary prompt plus `summary-prompt.md`; the request also carries the tool schemas          |
| Keeps the **two latest completed turns** verbatim              | Claude Code keeps only the **latest answer** verbatim (the inputs of the latest turns are in the summary) |
| `RemoveMessage` updates in the checkpoint                      | A `compact_boundary` in the transcript; older lines stay in the file but are not loaded                   |
| `SummaryError` for an empty or failed summary                  | `TurnFailed` for `compact_result: "failed"` or no boundary                                                |
| `Context: Earlier conversation summarized; recent turns kept.` | `Context: Earlier conversation summarized; the latest exchange kept.`                                     |
| `data/todos.sqlite`, `data/todo_checkpoints.sqlite`            | `data/todos.sqlite`, `data/todo_claude_home`                                                              |

Two Claude Code details to know:

- The record of the `/compact` command, including our instructions, stays in the history
  and is sent to the model with a note that it was a local command, not a request.
  It is not counted in the estimate.
- Each Claude Code request carries a large system prompt and the tool schemas (about
  4,000 tokens with this app). A summary is one extra request of that size. On Groq's
  free tier (8,000 tokens per minute for `openai/gpt-oss-20b`), the summary and the
  next answer can hit the rate limit; the chat then ends with `TurnFailed` and the
  conversation can be resumed.

### Reading order

1. `agent/summaries.ts`: the module comment, `summaryDue()`, then `Summarizer`.
2. `ClaudeSession.compact()` and `exchange()` in `agent/runtime.ts`.
3. `agent/prompt-templates/summary-prompt.md`.
4. `chat()` in `console.ts` and the `Summarizer` line in `main.ts`.
5. `config/summary.ts`.
6. The renamed `agent/memory.ts` and `agent/tools/todos.ts`.
7. The two new tests at the end of `tests/runtime.test.ts`.

### Exercises

1. Set `SUMMARY_TRIGGER_TOKENS=150`, state a goal, add a todo, state a preference, then
   ask for the goal and the preference. Watch for the `Context:` line.
2. Exit, start again, pick the conversation and ask again: the answer comes from the
   summary. Open the transcript under `data/todo_claude_home/projects/` and find the
   `compact_boundary` line.
3. Set the threshold to `1`: why is nothing summarized during the first three turns?
4. Say "Clean room is done": the todo is not deleted and no status changes.
5. Set `SUMMARY_TRIGGER_TOKENS=abc` and start: the error names the setting.

### Self-check

- Why can't Claude Code's automatic compaction be used for a 500-token threshold?
- Which parts of the summary come from Claude Code, and which from `summary-prompt.md`?
- After a summary, what does `getSessionMessages()` return, and why is that the right
  input for the next estimate?
- How many turns does Python keep verbatim, and how many does Claude Code keep?
- Why is the current todo list not taken from the summary?

### Verification

- `tests/v5.test.ts` (12 tests):
  - fresh storage: `data/todos.sqlite` and `data/todo_claude_home`, an old
    `study_plans.sqlite` is ignored; the tool names and the "Current todo list" section;
  - the setting: default 500, read from this app's `.env` only, invalid values rejected;
  - the estimate (chars ÷ 4 + 3 per message, tool calls and results included, command
    records left out), the exact threshold boundary, the three-turn rule, no
    transcript yet;
  - the console summarizes before the input, prints the notice after the answer, and
    stops without sending the input when the summary fails.
- `tests/runtime.test.ts` (opt-in, real Claude Code CLI with mock Groq), two new tests:
  - three turns, then `/compact`: the summary request contains the conversation and our
    rules; the next request has the summary and the latest answer but not the first
    input; the transcript after the boundary starts again; a resumed process loads the
    summary only;
  - a failed summary request: `TurnFailed("The conversation summary failed: ...")`
    and the saved messages are unchanged.
- One live check with the real Groq key on 2026-12-04, in a temporary data directory,
  threshold 150. The summary was about 150 tokens and kept the goal, the evening
  preference and the todo, and the answer after it was correct. A first run showed that
  `gpt-oss-20b` may write only `<analysis>`, which Claude Code then keeps whole; the
  instructions now require the `<summary>` block.
- `npm run check` passes (105 tests; the 6 runtime tests are opt-in).

## Version 6: tool execution history

### Learning goal and scope

Keep a short, per-conversation record of the tools that ran: name, requested
arguments, the actual result text and the time. A fifth, read-only tool,
`get_tool_history`, lets the model show those records when the user asks. The four
existing tools, the todo storage, the conversations and the rolling summaries stay as
they are.

Python version 6 learns this through LangGraph state: a `tool_history` field with its
own reducer, filled by a `call_tools` node that wraps `ToolNode`, and read by the tool
through the injected `ToolRuntime.state`. None of these exist here. Claude Code runs the
tools itself, so the application cannot wrap their execution. What Claude Code offers
instead are **hook events around each tool call**: `PostToolUse` after a successful
call and `PostToolUseFailure` after a failed one. They are the place where the
application observes tools, and the main learning point of this version.

The records cannot live in Claude Code's transcript (the counterpart of Python's
checkpoint): the application cannot add its own data to it. They live in the
application's own SQLite file, `data/tool_history.sqlite`, keyed by the conversation's
session ID. Ten records per conversation are kept, as in Python.

### Component diagram

Orange parts are new or changed.

```mermaid
flowchart TD
    IN[console.ts: one input] --> RUN[ClaudeSession.runTurn]
    RUN --> C["Claude Code CLI (built in):<br/>ReAct loop, runs the tools"]
    C -->|tool call| F["In-process MCP server:<br/>time, calculator, save_todo, delete_todo,<br/>get_tool_history"]
    F -->|result| C
    C -->|"PostToolUse (result)<br/>PostToolUseFailure (error)"| H[hooks.ts: toolHistoryHooks]
    H -->|"record() unless it was a lookup"| TH["tool-history.ts: ToolHistory<br/>(bound to this conversation)"]
    TH <--> DB[(data/tool_history.sqlite<br/>latest ten per conversation)]
    F -->|"get_tool_history: load()"| TH
    C -->|POST /v1/messages| G[Groq bridge] --> M[Groq model]
    C <--> TR[("Claude Code transcript<br/>(messages; a summary hides older ones)")]
    classDef changed fill:#fff3df,stroke:#c76a00,stroke-width:2px;
    class F,H,TH,DB changed;
```

### Built into Claude Code and application code

| Part                                                                  | Who provides it                                                 |
| --------------------------------------------------------------------- | --------------------------------------------------------------- |
| Running the tools and sending results back to the model               | Claude Code (since V1)                                          |
| Calling the app back after each call, with the result or the error    | Claude Code (`PostToolUse` / `PostToolUseFailure` hook events)  |
| The hook input: tool name, input, result or error, IDs, `duration_ms` | Claude Code                                                     |
| Tool requests and results in the saved transcript                     | Claude Code (not used: a summary hides older ones from the app) |
| What a record contains, the ten-record limit, the storage             | Application code (`agent/tool-history.ts`)                      |
| Leaving lookups out, turning the hook input into a record             | Application code (`toolHistoryHooks()` in `agent/hooks.ts`)     |
| The `get_tool_history` tool and its prompt section                    | Application code (`agent/tools/history.ts`, `system-prompt.md`) |

### What changed from version 5

| File                                                     | Change                                                                                                        |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `agent/tool-history.ts`                                  | New: `ToolHistory` with `record()` and `load()`, table `tool_history`, ten records kept per conversation      |
| `agent/hooks.ts`                                         | New `toolHistoryHooks()`: `PostToolUse` and `PostToolUseFailure` callbacks that write records                 |
| `agent/tools/history.ts`                                 | New: the `get_tool_history` tool, bound to one conversation's `ToolHistory`                                   |
| `agent/tools/index.ts`                                   | `createToolServer(todosDatabase, history)` serves five tools                                                  |
| `agent/runtime.ts`                                       | `buildOptions(..., history)` registers the two hooks next to `UserPromptSubmit`                               |
| `agent/prompt-templates/system-prompt.md`                | New section "Reviewing tool history", from the Python template                                                |
| `config/app.ts`, `main.ts`                               | `toolHistoryDatabase()` = `data/tool_history.sqlite`; one `ToolHistory` per run for the selected conversation |
| `tests/v6.test.ts`, `tests/runtime.test.ts`, older tests | New checks; older tests pass a history and expect five tools                                                  |

### How a record is made

For every tool call in the conversation Claude Code calls one of the two hooks in this
process, after the tool has finished and before it asks the model again:

1. **`PostToolUse`** for a successful call. `tool_response` is the content the tool
   returned; for our in-process tools it is the list of text blocks, joined into the
   record's `result`.
2. **`PostToolUseFailure`** for a failed call. `error` is the text the model received:
   the tool's own message for a result marked `isError` (for example
   `The divisor must not be zero.`), or Claude Code's message when the arguments do not
   match the tool's schema (`MCP error -32602: Input validation error: ...`). Errors are
   recorded as results, never as successes.

`toolHistoryHooks()` turns the hook input into a record: `tool_name` without Claude
Code's `mcp__todo__` prefix, `tool_args` as requested, `result`, and `timestamp`, the
local time with its UTC offset when the record is written. Calls of
`get_tool_history` itself are skipped, so lookups neither use the ten places nor nest
earlier lookups in later records. `ToolHistory.record()` inserts the row and deletes
this conversation's rows beyond the newest ten in one transaction.

If the history file cannot be written, the hook prints `Tool history: ...` and returns
normally: a missing record must not fail the user's turn. Ordinary chat calls no tool
and adds no record.

The records are not in the transcript, so:

- **Summaries** do not touch them. After `/compact` the saved messages of older tool
  calls are gone, but their records remain.
- **Restarts**: a new process for the same conversation builds a `ToolHistory` with the
  same session ID and reads the same rows. Another conversation sees only its own.
- **An unfinished turn**: a tool that finished before a failed model call was recorded
  then. Resuming sends its saved result again without running the tool, so nothing is
  recorded twice.

### Reading history through a tool

The model calls `get_tool_history` with `{}`. It never supplies a conversation ID:
an in-process tool handler is not told which session called it, so `main.ts` creates
one `ToolHistory` for the selected conversation and passes the same object to the tool
server and to the hooks. The tool returns `load()` as JSON, oldest to newest; an empty
list means no records. It does not change the history or run recorded calls, and prints
`Tool: Reading recent tool history.`.

The opt-in runtime test checks the order that matters: a lookup made after a save in
the same input, in a later model step, already sees the save, because the hook ran
before Claude Code sent the save's result back to the model.

### Differences from Python version 6

| Python `todo_list_assistant_agent` V6                                 | Here                                                                                      |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `tool_history` state field with the `add_tool_history` reducer        | Rows in `data/tool_history.sqlite`; `record()` inserts and trims in one transaction       |
| `call_tools` wraps `ToolNode` and matches results by `tool_call_id`   | `PostToolUse` / `PostToolUseFailure` hooks, one call at a time                            |
| Saved in the checkpoint database with messages and summary            | A separate file keyed by session ID; the transcript cannot hold application data          |
| Lookup reads the injected `ToolRuntime.state`                         | Lookup is bound to the selected conversation when the tool server is created              |
| `tool_history_limit = 10` in `config/agent.py`                        | `TOOL_HISTORY_LIMIT = 10` in `agent/tool-history.ts`                                      |
| Records `ToolNode`'s handled error text                               | Records the hook's `error`: the tool's `isError` text or Claude Code's validation message |
| `tool_name` such as `save_todo`                                       | The same: Claude Code's `mcp__todo__` prefix is removed                                   |
| Timestamp with microseconds                                           | Timestamp with milliseconds, same local time and offset                                   |
| Tool description: same-batch records appear after the batch completes | "Tools requested together with this lookup may not be recorded yet." (see below)          |

The prompt section is Python's text unchanged. The tool description is Python's with
two sentences adapted: "including restored checkpoints" becomes "including records
saved before a restart", and the batch sentence above. Python's graph merges a batch's
records only after the whole batch. Claude Code calls the hook after each call; whether
a lookup in the same model reply as another call sees it depends on Claude Code's order
of execution, which was not tested, so the wording stays cautious and keeps Python's
advice to look up in a later step.

Results of `save_todo` and `delete_todo` include the whole todo list after the change
(a V2 difference), so their records do too.

Python version 6 also moved its summary settings from `.env` into `config/agent.py`, set
a graph `recursion_limit` and renamed modules. None of that is taken over here:
`SUMMARY_TRIGGER_TOKENS` stays in this app's `.env` (the V5 exercises use it), and the
counterpart of a step limit is Claude Code's `maxTurns`, planned for V9.

### Reading order

1. `agent/tool-history.ts`: the module comment, `ToolCallRecord`, then `ToolHistory`.
2. `toolHistoryHooks()` and `responseText()` at the end of `agent/hooks.ts`.
3. `agent/tools/history.ts` and the new section of `system-prompt.md`.
4. The `ToolHistory` lines in `main.ts` and the `hooks` option in `buildOptions()`.
5. `tests/v6.test.ts`, then the two new tests at the end of `tests/runtime.test.ts`.

### Exercises

1. Ask for a multi-step calculation, then "Which tools ran? Show their arguments and
   times." Compare the answer with the rows in `data/tool_history.sqlite`.
2. Send ordinary chat, then ask again: no new record.
3. Ask for the history twice: lookups are not recorded.
4. Divide by zero, then ask for the history: the failure is recorded with its message.
5. Exit, choose the same conversation and ask again; then create a new conversation and
   ask there.
6. Make more than ten tool calls: which records remain?
7. With `SUMMARY_TRIGGER_TOKENS=150`, let a summary happen, then ask for the history.

### Self-check

- Why can the application not record tools the way Python's `call_tools` node does?
- Which hook runs for a result marked `isError`, and which text is recorded?
- Why are the records not read from Claude Code's transcript?
- How does `get_tool_history` know which conversation it serves?
- Why are lookups left out of the history?

### Verification

- `tests/v6.test.ts` (13 tests):
  - the store: empty start, four fields oldest first, local timestamp with offset, ten
    records kept per conversation, another conversation's records separate, a new
    instance reading the same file, its own file next to the todos;
  - the hooks: a success with the bare tool name and result text, a failure with its
    error, lookups skipped, an unwritable file reported without failing, registration
    next to `UserPromptSubmit`;
  - the tool: JSON results, no records added, no access to other conversations, an
    unreadable file as a failed tool result, the prompt section.
- `tests/runtime.test.ts` (opt-in, real Claude Code CLI with mock Groq), two new tests:
  - save then look up within one input: the lookup already sees the save; a division by
    zero is recorded through `PostToolUseFailure` with its message; lookups are not
    recorded; a new process for the same conversation reads both records; another
    conversation reads `[]`;
  - three turns including a save, then `/compact`: the save's messages are gone from the
    next request, and the lookup still returns its record.
- A probe of the bundled Claude Code CLI 2.1.332 (SDK 0.3.332) showed the hook inputs used
  here: `tool_response` as a list of text blocks for an in-process tool, and
  `PostToolUseFailure` for both an `isError` result and a schema validation failure.
- `npm run check` passes (118 tests; the 8 runtime tests are opt-in and pass with
  `TODO_TEST_CLAUDE_RUNTIME=1`). No live Groq check was made for this version.

## Version 7: tool observation and human approval

### Learning goal and scope

Learn two layers around one tool call: an **outer approval** step decides whether
the call may run at all, and an **inner observation** step prints when an allowed call
starts and finishes. Deleting a todo now needs a human decision in the console;
time, calculation, saving and history lookups run as before. The five tools, the todo
fields, the conversations, the summaries and the tool history stay unchanged.

Python version 7 composes two wrappers around `ToolNode` (`approve_tool_call` outside
`observe_tool_call`), pauses with LangGraph's `interrupt()`, saves the pending approval
in the checkpoint and resumes with `Command(resume=...)`; per-call `@task`s keep
completed calls from running again. Here the outer layer already exists: before
Claude Code runs a tool it makes a **permission decision**, and its last step is the
application's `canUseTool` callback. The inner layer wraps our own tool handlers,
which Claude Code calls only after the call is allowed. There is no interrupt and no
checkpoint: the approval happens **inside the running turn** while Claude Code waits
for the callback.

### Component diagram

Orange parts are new or changed.

```mermaid
flowchart TD
    M[Groq model requests a tool] --> C["Claude Code CLI (built in)"]
    C --> PRE[PreToolUse hooks: none here]
    PRE --> RULES["permission rules: allowedTools = []<br/>permission mode: default"]
    RULES --> CAN["approval.ts: canUseTool callback"]
    CAN -->|"other local tool"| ALLOW[allow]
    CAN -->|"delete_todo"| ASK["console.ts: ApprovalPrompt.ask<br/>Approve this call? [y/n/exit]"]
    ASK -->|y| ALLOW
    ASK -->|n| DENY["deny: not executed<br/>record the refusal"]
    ASK -->|"exit, Ctrl+C, Ctrl+D"| STOP["deny + interrupt: the turn stops<br/>record it, end the chat"]
    ALLOW --> OBS["tools/index.ts: observed()<br/>Tool call started / finished"]
    OBS --> H[tool handler]
    H --> POST["PostToolUse / PostToolUseFailure<br/>record (V6)"]
    POST --> C
    DENY --> C
    C -->|tool result or refusal| M
    classDef changed fill:#fff3df,stroke:#c76a00,stroke-width:2px;
    class RULES,CAN,ASK,DENY,STOP,OBS changed;
```

### Built into Claude Code and application code

| Part                                                                         | Who provides it                                                          |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Deciding before every call whether it may run, in a fixed order              | Claude Code (permission decision)                                        |
| Calling the app back for an undecided call and waiting for the answer        | Claude Code (`canUseTool`, with `toolUseID` and `mcpServer.source`)      |
| Never running a denied call; sending the denial to the model as a tool error | Claude Code                                                              |
| Stopping the turn on a denial with `interrupt: true`                         | Claude Code                                                              |
| The call ID in each in-process tool call's metadata                          | Claude Code (`_meta["claudecode/toolUseId"]`)                            |
| Which tools need approval, the prompt and its answers                        | Application code (`agent/approval.ts`, `ApprovalPrompt` in `console.ts`) |
| Start and finish lines with status and elapsed time                          | Application code (`observed()` in `agent/tools/index.ts`)                |
| History records of rejected calls                                            | Application code (`approvalCallback()`; no hook sees a denied call)      |

### What changed from version 6

| File                                                             | Change                                                                                                        |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `agent/approval.ts`                                              | New: `APPROVAL_TOOLS = ["delete_todo"]`, `approvalCallback()`, the decision types and the refusal texts       |
| `agent/runtime.ts`                                               | `buildOptions(config, bridge, conversation, services)`; `allowedTools: []`, `canUseTool`                      |
| `agent/tools/index.ts`                                           | `observed()` wraps every handler; `localToolName()` shared with the hooks and the approval step               |
| `agent/tool-history.ts`, `agent/hooks.ts`                        | `tryRecord()`: a storage failure is printed, not thrown, for hooks and approval alike                         |
| `console.ts`, `main.ts`                                          | `ApprovalPrompt` asks during the turn; leaving at it ends the chat with its own message                       |
| `system-prompt.md`, `tools/todos.ts`, `tools/history.ts`         | Python's V7 approval lines; `delete_todo` and `get_tool_history` descriptions mention approval and rejections |
| `tests/v7.test.ts`, `tests/services.ts`, `tests/runtime.test.ts` | New checks; a helper builds the services for older tests                                                      |

### The permission decision

For every tool call Claude Code decides, in this order, whether it may run:

1. **`PreToolUse` hooks** can allow, deny or change the call (none are used here).
2. **Permission rules**: an `allowedTools` entry pre-approves a tool,
   `disallowedTools` blocks it.
3. **The permission mode** (`default` here, so nothing is approved by mode).
4. **`canUseTool`**, for a call that is still undecided.

A probe of the bundled CLI showed the full sequence for one call: `PreToolUse`, then
`canUseTool`, then the tool handler, then `PostToolUse`. A `PreToolUse` hook therefore
cannot be the inner observer: it runs before approval.

The options pre-approve nothing (`allowedTools: []`), so every call reaches the
callback. `approvalCallback()` allows the other local tools at once, asks the human
about `delete_todo`, and denies anything that is not a tool of this process's own
server (`mcpServer.source === "sdk"`). Pre-approving the other tools in `allowedTools`
would also work, but the SDK then warns on every start that those rules shadow
`canUseTool`, so the callback is kept as the single decision point.

### Approval inside the turn

`ApprovalPrompt.ask` prints the request and waits:

```text
------
Human approval required
Tool: delete_todo
Call ID: call_3
Arguments:
{
  "project": "Clean room",
  "date": "2026-11-06"
}
Approve this call? [y/n/exit]: y
------
------
Tool call started: name=delete_todo, id=call_3
Tool: Deleted todo: Clean room, 2026-11-06.
Tool call finished: name=delete_todo, id=call_3, status=success, elapsed=0.002s
------
Assistant: ...
```

- `y`/`yes`: allow. The handler runs inside the observer, and `PostToolUse` records it.
- `n`/`no`: deny with Python's refusal text ("The user rejected this tool call. It was
  not executed. Do not retry ..."). The model reads it as a failed tool result and
  can explain it. No hook sees a denied call, so the callback records the refusal in
  the tool history itself.
- `exit`/`quit`, Ctrl+C or Ctrl+D: deny with `interrupt: true`. Claude Code stops the
  turn (`error_during_execution`) and gives the model its own "the user doesn't want
  to proceed" result; the next input arrives after a
  `[Request interrupted by user for tool use]` line. The call is recorded as not
  executed, the console prints
  `The tool call was not approved or executed, and this turn stopped.`, and the chat
  ends. The next start reports an unfinished last turn, as in V4.
- Anything else asks again. Answers are trimmed and case-insensitive; they are never
  chat messages.

The difference from Python matters: a pending approval is **not saved**. Claude Code
waits for the callback inside the turn, and a process that exits takes the waiting
call with it. Python keeps the interrupt in its checkpoint and shows it again after a
restart; here leaving refuses the call, and the user asks again later if they still
want it.

Python also needs per-call `@task`s so that a pause does not rerun completed calls of
the same batch. Claude Code already writes each tool result to the transcript when it
is produced, and resuming an unfinished turn sends saved results again without
running tools (V4). A reply asking for several protected calls asks about them one by
one; the mock model makes one call per reply, so that case is not tested.

### Observation

`observed()` wraps each handler of the in-process server: it prints
`Tool call started: name=..., id=...`, runs the handler once and prints
`Tool call finished: name=..., id=..., status=..., elapsed=...s`. Status is `success`,
`error` for a result marked `isError` (for example dividing by zero) or `exception`
when the handler throws; the error then continues to Claude Code. The call ID comes
from the metadata Claude Code sends with each in-process call. Because Claude Code
calls a handler only after the permission decision, waiting for a human is never
measured and a rejected call prints nothing.

Two things are outside the observer: a call whose arguments do not match the schema
fails before the handler (`PostToolUseFailure` still records it), and Claude Code's
own `duration_ms` in the `PostToolUse` input, which would be an alternative timer.

### Differences from Python version 7

| Python `todo_list_assistant_agent` V7                            | Here                                                                                  |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `approve_tool_call` wrapper outside `observe_tool_call`          | Claude Code's permission decision (`canUseTool`) outside `observed()` around handlers |
| `interrupt()` saves the pending approval; restart shows it again | The turn waits for the callback; leaving refuses the call and stops the turn          |
| `Command(resume={interrupt_id: {"approved": bool}})`             | The callback returns allow or deny                                                    |
| Per-call `@task` results avoid repeating completed calls         | Not needed: results are in the transcript and resuming does not rerun tools           |
| `approval_tools` in `config/agent.py`                            | `APPROVAL_TOOLS` in `agent/approval.ts`                                               |
| Exit at the prompt: "Approval is still pending..."               | "The tool call was not approved or executed, and this turn stopped."                  |
| Pending requests have no history record                          | A refused or abandoned request is recorded as not executed                            |
| `perf_counter()`, ToolMessage status `success`/`error`/`command` | `performance.now()`, `isError` → `error`; `command` does not exist here               |
| "the graph pauses for separate human approval"                   | "the application pauses for separate human approval" in the `delete_todo` description |

The prompt lines are Python's. The `get_tool_history` description gains Python's
sentence about rejected requests; its V6 wording otherwise stays.

### Reading order

1. `agent/approval.ts`: the module comment (the permission order), then
   `approvalCallback()`.
2. `allowedTools` and `canUseTool` in `buildOptions()` (`agent/runtime.ts`).
3. `ApprovalPrompt` and the `approvals?.left` branch of `chat()` in `console.ts`.
4. `observed()` in `agent/tools/index.ts`.
5. `tests/v7.test.ts`, then the two approval tests in `tests/runtime.test.ts`.

### Exercises

1. Save a todo, ask to delete it and answer `y`. Find the approval lines, then the
   start and finish lines, then the answer.
2. Repeat with `n`: the todo stays. Ask "Which tools ran?" and compare the rejected
   record with the executed one.
3. Answer `exit` at the prompt. Start again and choose the conversation: what does the
   console say, and what does the model know about the refused call?
4. Divide by zero: which status does the finish line show, and why is it not
   `exception`?
5. Add `"mcp__todo__delete_todo"` to `allowedTools` in a scratch copy: why is the
   human never asked, and what does the SDK print at startup?

### Self-check

- In which order does Claude Code decide whether a call may run, and where does
  `canUseTool` sit?
- Why is the observer a wrapper around the handler and not a `PreToolUse` hook?
- Why must the callback record a rejection itself?
- What happens to a waiting approval when the process exits, and how does Python
  differ?
- Why does this version not need anything like Python's per-call `@task`?

### Verification

- `tests/v7.test.ts` (9 tests): the callback allows other local tools without asking,
  asks about `delete_todo` with name, call ID and arguments, allows unchanged after
  approval, denies and records a rejection, denies with `interrupt` and records leaving,
  denies tools from other servers; the prompt asks again on unknown answers and treats
  `exit`, `quit`, Ctrl+C and Ctrl+D as leaving; the chat ends after a stopped turn; the
  options pre-approve nothing and set `canUseTool`; the prompt and description text.
- `tests/runtime.test.ts` (opt-in, real Claude Code CLI with mock Groq), two new tests:
  approval is asked before the handler starts and the deletion happens; a rejection
  keeps the todo, never starts the handler and reaches the model as the refusal; a
  pre-approved tool is never asked about and a division by zero finishes with
  `status=error`; the history holds the deletion, the refusal and the failed
  calculation in order; leaving at the prompt stops the turn, keeps the todo and
  leaves the transcript unfinished.
- A probe of the bundled Claude Code CLI 2.1.332 (SDK 0.3.332) showed the order
  `PreToolUse` → `canUseTool` → handler → `PostToolUse`, no `PostToolUseFailure` or
  `PermissionDenied` hook for a call denied by the callback, the call ID in the handler's
  `_meta`, and the interrupted turn described above.
- `npm run check` passes; all runtime tests pass with `TODO_TEST_CLAUDE_RUNTIME=1`.
  No live Groq check was made for this version.

## Version 8: structured todo arrangement drafts

### Learning goal and scope

Learn to use model-generated structured data as input to deterministic program
logic. The new feature proposes durations for named tasks on one date within a
total budget the user gives. It does not force ordinary replies into a schema. Todo
records still have exactly project/minutes/date, and existing todos and
conversations stay where they are. A second new tool, `list_todos`, reads saved
todos as plain JSON for the model to present.

Python version 8 adds a draft node to its graph: the request tool only accepts the
constraints, the draft node calls the model with `with_structured_output(...,
method="json_mode")`, validates with Pydantic and the business rules, writes one
formatted `AIMessage` and ends the run; the draft lives in the checkpointed State.
Here three Claude Code features take those places:

- **`outputFormat`** on a separate, one-shot `query()`: Claude Code offers the
  model a `StructuredOutput` tool whose input schema is our JSON Schema, checks the
  call against it, and returns the object as the result's `structured_output`.
- **`claude/endTurn`** in a tool result's `_meta`: Claude Code ends the turn on that
  result, so no model call follows and the draft is shown as generated.
- **`canUseTool`**, from V7, refuses a draft request that is not alone in its batch.

The business checks, the draft store, the batch record and the reply text are
application code.

### Component diagram

Orange parts are new or changed.

```mermaid
flowchart TD
    U[Console input] --> H["UserPromptSubmit hook<br/>saved todos + latest draft"]
    H --> C["Claude Code CLI (built in)"]
    C --> M[Groq model through the bridge]
    M -->|reply with tool calls| B["Bridge records the batch<br/>tool-batches.ts"]
    B --> C
    C --> P["canUseTool: draftRequestScreen()<br/>then approval (V7)"]
    P -->|mixed batch| X["Refused, recorded<br/>nothing runs"]
    P -->|alone| T["generate_todo_draft handler"]
    T --> Q["Separate query() with outputFormat<br/>StructuredOutput tool, no retry"]
    Q --> V["todoDraftSchema + validateDraft()"]
    V --> S["drafts.ts: latest draft per conversation"]
    V --> R["Tool result with claude/endTurn<br/>the reply; the turn ends"]
    R --> E[Console prints the draft]
    C -->|explicit save request later| DB[save_todo: todo database]
    classDef changed fill:#fff3df,stroke:#c76a00,stroke-width:2px;
    class H,B,P,X,T,Q,V,S,R changed;
```

### Built into Claude Code and application code

| Part                                                           | Provided by                                                       |
| -------------------------------------------------------------- | ----------------------------------------------------------------- |
| A JSON Schema output mode with a `StructuredOutput` tool       | Claude Code (`outputFormat`)                                      |
| Checking the model's output against the schema                 | Claude Code (the result is `error_max_structured_output_retries`) |
| Repair retries after a schema mismatch                         | Claude Code (`MAX_STRUCTURED_OUTPUT_RETRIES`); turned off here    |
| Ending a turn on a tool result, with no model call after it    | Claude Code (`_meta["claude/endTurn"]` on a successful result)    |
| Asking the permission step about each call before it runs      | Claude Code (`canUseTool`, V7)                                    |
| Strict record checks and the user's requirements               | Application code (`agent/schemas.ts`)                             |
| The draft prompt, the separate query and the reply text        | Application code (`agent/draft.ts`, `draft-prompt.md`)            |
| The latest draft per conversation and its context section      | Application code (`agent/drafts.ts`, `hooks.ts`, `prompts.ts`)    |
| Knowing which calls came in one reply; the alone-in-batch rule | Application code (bridge observer, `agent/tool-batches.ts`)       |
| `list_todos`                                                   | Application code (`agent/tools/todos.ts`)                         |

### What changed from version 7

| File                                                              | Change                                                                                      |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `agent/schemas.ts`                                                | New: `todoDraftSchema`, `todoDraftRequestShape`, `validateDraft()`                          |
| `agent/draft.ts`                                                  | New: `claudeDraftGenerator()` (the one-shot query), `createDraft()` (checks and reply text) |
| `agent/drafts.ts`, `config/app.ts`                                | New: `TodoDrafts` in `data/todo_drafts.sqlite`, one draft per conversation                  |
| `agent/tools/draft.ts`, `agent/tools/todos.ts`                    | New tools `generate_todo_draft` and `list_todos`                                            |
| `agent/tool-batches.ts`, `agent/model/bridge.ts`                  | New: the bridge reports each reply's tool calls; `draftRequestScreen()`                     |
| `agent/approval.ts`                                               | `approvalCallback()` takes a screen that can refuse a call before approval                  |
| `agent/hooks.ts`, `agent/prompts.ts`                              | Each input also carries the latest draft, or a note that there is none                      |
| `agent/runtime.ts`                                                | `draftOptions()`; a turn ended by a tool returns that tool's text as the reply              |
| `agent/conversations.ts`                                          | A turn ended by a successful draft counts as finished                                       |
| `system-prompt.md`, `draft-prompt.md`                             | Python V8's listing and draft sections; the draft prompt                                    |
| `tests/v8.test.ts`, `tests/runtime.test.ts`, `tests/mock-groq.ts` | New checks; the mock can return several tool calls in one reply                             |

### Two layers of validation

`todoDraftRequestShape` is the tool's argument schema, so Claude Code's MCP
validation checks it before the handler runs: distinct, nonblank task names
without surrounding spaces, a real `YYYY-MM-DD` date and a 1–1440 budget. The
handler then requires at least one minute per task. These are the constraints the
outer model copied from the user; whether it understood the request and copied it
accurately is still up to the model.

The generated draft is checked twice. Claude Code checks the `StructuredOutput`
call against the JSON Schema (made from the Zod schema with `z.toJSONSchema`, in
the draft-07 dialect Claude Code uses). The application then parses it with
`todoDraftSchema` — strict objects, integers, nonblank names and real dates, which
a JSON Schema cannot fully express — and `validateDraft()` checks the user's
requirements: every requested task exactly once, the requested date on every
todo, and a total within the budget. 70 + 30 minutes are valid records but break a
90-minute request.

### Generation and presentation

`claudeDraftGenerator()` runs a separate Claude Code process for each draft: no
tools of ours, no hooks, `persistSession: false`, the same model and bridge. Its
system prompt is Python's draft prompt plus the JSON Schema, and its user message
is the accepted request as JSON. `MAX_STRUCTURED_OUTPUT_RETRIES=0` turns off
Claude Code's repair retry: one model request, as in Python. Plain text, a schema
mismatch or a cut-off call ends that query with
`error_max_structured_output_retries`.

The handler stores a valid draft and returns its text with `claude/endTurn`. The
result message then has an empty `result` and `stop_reason: "tool_use"`, so
`ClaudeSession` uses the last tool result's text as the reply:

```text
You: Propose Python and English on 2026-11-09 within 90 minutes
------
Tool call started: name=generate_todo_draft, id=call_1
Tool call finished: name=generate_todo_draft, id=call_1, status=success, elapsed=1.204s
------
Assistant: Todo draft for 2026-11-09:
- Python: 50 minutes
- English: 40 minutes
Total: 90 / 90 minutes.
Not saved. Ask to save this draft if you want to keep it.
```

A failure, whether a model error, a schema mismatch or a broken requirement, also
ends the turn, with "Could not create a valid draft. Draft generation did not save
any todos. Details: ...". It is a successful result too, because Claude Code never
ends a turn on an error result. There is no retry and no partial proposal.

### The latest draft

The draft is kept in `data/todo_drafts.sqlite`, one row per conversation. It
survives restarts and summaries, because it is not part of the transcript. Each
input carries it after the saved todos, under "# Latest validated proposal", with
Python's wording: a candidate, not saved records, and only an explicit save
request authorizes `save_todo`. When there is none, the section says so, so an old
proposal still visible in the history is not taken as current. A new request
clears the draft before generation, so a failed replacement leaves no draft. A
later "save it" is carried out with `save_todo` per record, with each write
committed on its own.

### Alone in its batch

A draft ends the turn, so a call requested with it would lose its follow-up, and a
save in the same reply would write before the draft is shown. Python rejects the
whole batch before any tool runs. Claude Code shows the permission step and hooks
one call at a time, and the transcript does not have the batch yet when the first
call is asked about. The bridge does have it: it sees the model's whole reply
before Claude Code does, so it reports the reply's calls to `ToolBatches`, and
`draftRequestScreen()` in `canUseTool` looks up the batch of each call:

- A batch with a draft request clears the older draft.
- If the batch has other calls too, each call is refused with Python's message
  ("Call generate_todo_draft alone in its batch. No tools in this batch were
  executed.") and recorded in the tool history. The approval prompt is never shown.

Every call of the batch reaches `canUseTool`, so each is refused and each result
carries Python's explanation; none of the calls runs.

The mock of Groq gives tool calls fixed-width IDs (`call_001_00`, `call_001_01`). When
one ID of a batch is a prefix of another (`call_1` and `call_1_1`), Claude Code
misplaces the results and sends "[Tool result missing due to internal error]" for the
later calls. Groq's random IDs never overlap that way. An earlier mock did, which
first looked like a Claude Code rule for refused calls; it was corrected while
building V10.

### Differences from Python version 8

| Python `todo_list_assistant_agent` V8                        | Here                                                                                          |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| Request tool, then a graph draft node                        | One handler: validate, generate, check, store and return the reply                            |
| `with_structured_output(method="json_mode")` + Pydantic      | `outputFormat` JSON Schema (`StructuredOutput` tool) + Zod                                    |
| Draft prompt: "Return JSON only, with no ... tool calls"     | "... by calling the StructuredOutput tool once, with no ... other tool calls"                 |
| Raw `finish_reason` checks for truncation and filtering      | A cut-off call fails the schema check and is reported as a mismatch                           |
| One `AIMessage` from the draft node, then END                | A tool result with `claude/endTurn`; the console prints it                                    |
| API failure propagates; the draft node resumes later         | API failure ends the turn with the explanation; ask again                                     |
| `todo_draft` in the checkpointed State                       | `data/todo_drafts.sqlite`, one row per conversation                                           |
| History records "Draft request accepted..."                  | History records the reply: the draft or the explanation                                       |
| A failed draft is an `AIMessage`; the request tool succeeded | A failed draft is a successful tool result (observer status `success`): only those end a turn |

Prompt and tool text match Python, except "the graph" became "the application"
and the draft prompt's output line names the StructuredOutput tool. The saved-todos
bullets keep this application's wording: the list arrives with each input.

### Reading order

1. `agent/schemas.ts`: the two schemas and `validateDraft()`.
2. `agent/draft.ts`: `claudeDraftGenerator()`, then `createDraft()`.
3. `agent/tools/draft.ts`, and `draftOptions()` and `toolResultText()` in `agent/runtime.ts`.
4. `agent/drafts.ts` and `draftContext()` in `agent/hooks.ts`.
5. `agent/tool-batches.ts`, the observer in `agent/model/bridge.ts`, and the screen in `agent/approval.ts`.
6. `tests/v8.test.ts`, then the two draft tests in `tests/runtime.test.ts`.

### Exercises

1. Ask for Python and English on 2026-11-09 within 90 minutes, without saving. Look at
   `data/todo_drafts.sqlite` and check that `data/todos.sqlite` is unchanged.
2. In the tests, give the draft model 70 + 30 minutes for a 90-minute request and
   watch the business check reject a structurally valid draft.
3. Give it a string duration, a missing task, a wrong date or plain text instead of a
   StructuredOutput call. Which layer rejects each?
4. Restart, choose the conversation, ask what you proposed, then ask to save one item.
   Which tool does the model use, and does the approval prompt appear?
5. Set `MAX_STRUCTURED_OUTPUT_RETRIES` to 2 in a copy of `draftOptions()` and repeat
   exercise 3. How many draft requests reach the mock?
6. Make the mock return a save and a draft request in one reply. What does the model
   read for each call, and what does the tool history show?
7. Compare `list_todos` and normal chat with the draft path: which of them need an
   output schema?

### Self-check

- What does Claude Code check about the draft, and what can only the application check?
- Why is the draft query a separate `query()` and not a mode of the chat session?
- How does a tool end the turn, and why can a failed draft not be an error result?
- Why is the draft kept outside the transcript?
- Why does the bridge, not a hook, know which calls came together?

### Verification

- `tests/v8.test.ts` (19 tests): strict records and request constraints; business
  rejection (budget, missing or duplicate task, date); the reply text and failure
  explanations; the tool stores a valid draft with `claude/endTurn`, keeps none after a
  failure and refuses a budget below one minute per task without generating; the
  draft store per conversation and its context section (present, absent, unreadable);
  the batch screen through the whole permission callback (a lone request runs and
  clears the older draft; a mixed batch is refused, recorded and never reaches the
  approval prompt); the batch record's size; the bridge reports a reply's calls before
  answering; `list_todos` filters and errors; a turn ended by a draft counts as
  finished; `draftOptions()` (no tools, no transcript, no retry, bridge token only); the
  prompt text.
- `tests/runtime.test.ts` (opt-in, real Claude Code CLI with mock Groq), two new tests:
  one structured query with the draft prompt, the schema and the request; the draft as
  the reply with no model call after it; no todo written; the conversation counts as
  finished; the next input carries the draft; an over-budget replacement is explained
  and clears it; a schema-invalid output is not retried. And a save mixed with a draft
  request: neither runs, both get Python's explanation, both are recorded, and the
  draft query is never made.
- Probes of the bundled Claude Code CLI 2.1.332 (SDK 0.3.332): `outputFormat` adds a
  `StructuredOutput` tool and returns `structured_output`; without the setting Claude
  Code nudges and re-asks after plain text or a schema mismatch;
  `MAX_STRUCTURED_OUTPUT_RETRIES=0` makes one request; `claude/endTurn` is read from
  the tool result, not the tool definition, and is ignored for error results; a batch's
  calls run one after another; and a PreToolUse hook cannot see the batch in the
  transcript.
- `npm run check` passes, and all runtime tests pass with `TODO_TEST_CLAUDE_RUNTIME=1`.
  No live Groq check was made for this version, so whether gpt-oss on Groq calls the
  StructuredOutput tool reliably is not verified. A finished model reply cut off by
  `max_tokens` was not tested.

## Version 9: basic call limits and error handling

### Learning goal and scope

Learn to bound one input and to tell apart the failures a user or the model can
correct from those it cannot. Each input may make at most 6 model requests and 8
tool calls. A tool input the model can fix goes back to it with an explanation; a
database failure stops the turn; a failed model request is retried by the request
layer only, and the console explains the final failure by its kind. Tools, todos,
drafts and conversations are unchanged.

Python version 9 counts both limits in its graph State, resets them with each new
input, rejects a whole tool batch that would pass the tool limit, classifies errors
with `InputValueError`/`InputTypeError`, and leaves retries to the Groq SDK
(`max_retries=1`). Here Claude Code owns part of this:

- **`maxTurns`** stops an input after that many model requests, with an
  `error_max_turns` result. The tools of the last request still run.
- **Request retries** (`CLAUDE_CODE_MAX_RETRIES`, set from `maxRetries` since V1),
  with the failure's HTTP status in the result (`api_error_status`).

Claude Code has no limit on tool calls. The tool quota, the error classes, the tool
wrapper and the console's explanations are application code.

### Component diagram

Orange parts are new or changed.

```mermaid
flowchart TD
    U[Console input] --> S["ClaudeSession.runTurn()<br/>turn.startTurn()"]
    S --> C["Claude Code CLI (built in)<br/>maxTurns = 6, request retries"]
    C --> M[Groq model through the bridge]
    M -->|reply with tool calls| B["Bridge records the batch"]
    B --> C
    C --> P["canUseTool: batchRules()<br/>turn.admits(batch)?"]
    P -->|over the limit| L["Allowed without asking<br/>wrapper refuses, claude/endTurn"]
    P -->|within| A["Draft rule, approval (V7, V8)"]
    A --> W["Tool wrapper: observed(handled(tool))"]
    W -->|InputError| E["Failed result:<br/>Tool input is invalid ... Details"]
    W -->|StorageError| D["Stop: claude/endTurn<br/>Database operation failed"]
    C -->|error_max_turns| X["Model-call limit reply"]
    C -->|API error after retries| F["describeApiError(status)<br/>console ends the chat"]
    classDef changed fill:#fff3df,stroke:#c76a00,stroke-width:2px;
    class S,C,P,L,W,E,D,X,F changed;
```

### Built into Claude Code and application code

| Part                                                             | Provided by                                                         |
| ---------------------------------------------------------------- | ------------------------------------------------------------------- |
| A model-request limit per input and its `error_max_turns` result | Claude Code (`maxTurns`)                                            |
| Retrying a failed model request                                  | Claude Code (`CLAUDE_CODE_MAX_RETRIES`)                             |
| The failed request's HTTP status                                 | Claude Code (`api_error_status` in the result)                      |
| Ending a turn on a tool result                                   | Claude Code (`claude/endTurn`, V8)                                  |
| The limits' values                                               | Application code (`config/limits.ts`)                               |
| The tool-call quota, whole-batch refusal and the stop messages   | Application code (`agent/turn-control.ts`, `agent/tool-batches.ts`) |
| Input errors and storage errors                                  | Application code (`agent/errors.ts`, the tool wrapper)              |
| Timeout and connection statuses from the bridge                  | Application code (`agent/model/bridge.ts`)                          |
| The console's explanation of each kind of failure                | Application code (`console.ts`)                                     |

### What changed from version 8

| File                                                             | Change                                                                                    |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `config/limits.ts`                                               | New: `TURN_LIMITS` (6 model requests, 8 tool calls), edited in code as in Python          |
| `agent/turn-control.ts`                                          | New: `TurnControl`, each input's tool allowance and a stop a tool requests                |
| `agent/errors.ts`                                                | New: `InputError` and `StorageError`; the todo, history and draft errors extend them      |
| `agent/tools/index.ts`, `agent/tools/result.ts`                  | The wrapper `handled()`; `observed()` refuses over-limit calls and calls after a stop     |
| `agent/tools/*.ts`                                               | Tools throw their errors; the calculator's failures are input errors                      |
| `agent/tool-batches.ts`, `agent/approval.ts`                     | `batchRules()` replaces `draftRequestScreen()`: the tool limit first, then the draft rule |
| `agent/runtime.ts`                                               | `maxTurns`; `runTurn()` resets the allowance and returns or throws a stop (`TurnStopped`) |
| `agent/model/bridge.ts`                                          | A timeout reaching Groq is 504, a failed connection 502                                   |
| `agent/conversations.ts`                                         | A turn ended by the tool-call limit counts as finished                                    |
| `console.ts`, `main.ts`                                          | `describeApiError()`; a database stop ends the chat; the turn control is wired in         |
| `tests/v9.test.ts`, `tests/services.ts`, `tests/runtime.test.ts` | New checks; tests call the served tools through an MCP client                             |

### Model count and controlled exit

`buildOptions()` passes `maxTurns: 6`. Claude Code counts the model requests of one
input; summaries and drafts are separate queries and are not counted. When the
sixth request asks for tools, Claude Code still runs them, then ends the input with
an `error_max_turns` result instead of a seventh request. `runTurn()` replies with
Python's message:

```text
Assistant: This turn reached the model-call limit (6). Completed tool results and saved todos were kept. Send a new message to continue.
```

The transcript then ends with the last tool result, so after a restart the
conversation is reported as unfinished; the next input continues normally.

### Tool count and whole batches

`TurnControl` counts the tool calls of one input. Its verdict is per batch: the
first time Claude Code asks `canUseTool` about any call of a batch, `admits()` takes
the whole batch from the bridge's record (V8) and either admits all its calls,
using one place per call, or refuses them all. An admitted batch counts in full even
if a call is then refused by the draft rule or the user, as in Python.

An over-limit call is **allowed** in `canUseTool`, without the approval prompt. A
denial would also stop it, but Claude Code would then ask the model again. Instead
the tool wrapper does not run it: it returns Python's text with `claude/endTurn`:

```text
Not executed: this batch exceeds the turn's tool-call limit. Continue only after a new user request.
```

Every call of the batch does the same; Claude Code ends the turn after the batch,
with no model call, and the console prints the stop message:

```text
Assistant: This batch exceeds the remaining tool-call budget (6/8 used; 3 requested). No tools in this batch were executed. Earlier completed work was kept. Send a new message to continue.
```

The refused calls are recorded in the tool history with that text, as Python
records their ToolMessages. A turn ended this way counts as finished after a
restart. `runTurn()` calls `turn.startTurn()` before each input, so every input
starts with a new allowance.

### Error classification

Python's `handle_tool_error` explains known input errors and lets everything else
propagate. The tool wrapper `handled()` does the same for each tool:

- **`InputError`** (a todo's name, date or minutes, a list filter, the calculator's
  division by zero, nonfinite numbers or overflow, a budget below one minute per
  task) becomes a failed result: "Tool input is invalid. Check the arguments before
  calling again, or explain the issue to the user. Details: ...".
- **`StorageError`** (a todo, history or draft database that cannot be opened, read
  or written) stops the turn. A retry would not help, so the result carries
  `claude/endTurn` and Python's console text, "Database operation failed. Check the
  SQLite file or try again later. Details: ...". Claude Code ends a turn only after
  the whole batch, so a later call of the same batch is not run and returns the same
  text. `runTurn()` throws `TurnStopped`; the console prints the message and ends
  the chat.
- Any other error is a bug and is not converted.

Arguments that do not match a tool's schema never reach the handler: the MCP layer
rejects them with its own "Input validation error" text. `minutes` must be an
integer there, so `true`, `"30"` and `30.5` are rejected before `save_todo` runs.

### Retries and failed model requests

Claude Code retries a failed request `maxRetries` times (1: at most two attempts);
the bridge and the console add no retry. If the last attempt fails, the result has
`is_error` and `api_error_status`, and `TurnFailed` carries the status.
`describeApiError()` gives Python's advice for it:

| Status    | Advice                                                                |
| --------- | --------------------------------------------------------------------- |
| 401       | Authentication failed. Check GROQ_API_KEY in the agent-local .env.    |
| 403       | Permission denied. Check your API key's access to the selected model. |
| 404       | Model or endpoint not found. Check AGENT_MODEL and GROQ_BASE_URL.     |
| 400, 422  | The provider rejected the request. Check the model's supported ...    |
| 429       | The provider rate limit or quota was reached. ...                     |
| 504       | The model request timed out. Check the connection and configured ...  |
| 502       | Could not connect to the model provider. Check your network and ...   |
| other 5xx | The model provider reported a server error. Try again later.          |
| other     | The provider request failed with HTTP N. Check its error details.     |

A timeout or a failed connection never gets an HTTP response from Groq, so the
bridge answers Claude Code with 504 or 502 for it; Claude Code retries those like
server errors. The console prints "This turn failed. <advice> Details: <Claude
Code's message>" and ends the chat, as Python does.

### Differences from Python version 9

| Python `todo_list_assistant_agent` V9                         | Here                                                                                |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Model limit: the model node returns a final `AIMessage`       | `maxTurns`; the reply is the same text, but the transcript ends with a tool result  |
| Counters in the checkpointed State                            | `TurnControl` in memory, reset by `runTurn()`; `maxTurns` is counted by Claude Code |
| Over-limit ToolMessages have status `error`                   | Successful results with `claude/endTurn` (only those end a turn)                    |
| `ToolInvocationError` and Pydantic errors get the prefix      | Schema mismatches keep the MCP layer's text                                         |
| `StrictInt` also rejects `30.0`                               | JSON `30.0` arrives as the integer 30 and is accepted                               |
| `sqlite3.Error` propagates out of the graph                   | A tool's `StorageError` stops the turn through a tool result the model later reads  |
| The Groq SDK retries 408, 409, 429, 5xx and connection errors | Claude Code's rules: in probes it also retried 401 and 404 once, not 400 or 403     |
| Error classes by SDK exception                                | Classes by HTTP status; a provider 502/504 reads as a connection failure/timeout    |

An unreadable todo or draft database when an input starts is still described in the
context (V2, V8), not a stop. `list_todos` has one date message ("must be a valid
YYYY-MM-DD date"), like `save_todo` since V2. `save_todo`'s description gains
Python's line about actual integers.

### Reading order

1. `config/limits.ts` and `agent/turn-control.ts`.
2. `batchRules()` in `agent/tool-batches.ts`, then the verdicts in `agent/approval.ts`.
3. `agent/errors.ts`, then `handled()` and `observed()` in `agent/tools/index.ts`.
4. `runTurn()` and `resultText()` in `agent/runtime.ts`.
5. `describeApiError()` and `chat()` in `console.ts`; the failure branch of the bridge.
6. `tests/v9.test.ts`, then the five new tests at the end of `tests/runtime.test.ts`.

### Exercises

1. Ask for a sum that needs many calculator steps. When does the model-call limit
   appear, and which results were kept?
2. Make the mock return two batches of three calls with a limit of 4. What does the
   model read for the second batch, and what does the next input start with?
3. Ask to divide by zero, then to save a todo for "2026-02-30". Find both explanations
   in the tool history.
4. Replace `data/todos.sqlite` with a directory and ask to list todos. Which message
   appears, and what happens to a second call in the same batch?
5. Point `GROQ_BASE_URL` at a closed port and at a server that never answers. Count
   the attempts and compare the advice.
6. Set `maxRetries` to 0 and repeat exercise 5.

### Self-check

- Which limit does Claude Code enforce, and which one does the application enforce?
- Why is an over-limit call allowed in `canUseTool` and refused by its wrapper?
- Why does a database failure stop the turn instead of going back to the model?
- What does Claude Code retry, and why does the console not retry?

### Verification

- `tests/v9.test.ts` (16 tests): the allowance per batch, its reset and the first
  stop; `TURN_LIMITS` and `maxTurns: 6`; the batch rules through the permission
  callback (an over-limit call allowed without asking, the limit before the draft
  rule with the older draft cleared, a mixed batch still refused); through an MCP
  client: input errors with Python's prefix for the calculator, `save_todo`,
  `list_todos` and the draft tool; non-integer minutes rejected before the tool; a
  database failure stops the turn and the chat and skips the rest of the batch; an
  over-limit batch refused with Python's text and `claude/endTurn`; the error classes;
  the advice per status; the bridge's 504 and 502; the console after a failed request
  and after a database stop; a turn ended by the limit counts as finished.
- `tests/runtime.test.ts` (opt-in, real Claude Code CLI with mock Groq), five new
  tests: the model-call limit with `maxTurns: 2` (two requests, both saves kept, a new
  allowance for the next input); a batch over the tool limit (no model call after it,
  Python's stop message, the conversation counts as finished, the next input starts
  over and the model reads the refusal); an input error reaches the model with the
  prefix; a database failure stops the turn after one request without running the
  second call; a 401 carries its status.
- Probes of the bundled Claude Code CLI 2.1.332 (SDK 0.3.332): `maxTurns: 3` made three
  requests and ended with `error_max_turns` ("Reached maximum number of turns (3)");
  a later input in the same session works; with one retry, statuses 401, 404, 429,
  500 and 503 were tried twice and 400 and 403 once; the result carries
  `api_error_status`; `claude/endTurn` takes effect after the whole batch.
- `npm run check` passes, and all runtime tests pass with `TODO_TEST_CLAUDE_RUNTIME=1`.
  No live Groq check was made for this version; real rate limits and timeouts were
  only simulated.

## Version 10: MCP tools from a local mcp.json

### Learning goal and scope

Expose tools of an external process or HTTP server through the same loop, and
tell apart what the MCP client does (processes, connections, tool lists, calls)
from what the application still decides (which tools the model sees, which calls
need approval, the tool budget). No `mcp.json` gives the V9 behavior. Todos,
drafts, history and conversations are unchanged.

Python version 10 opens its own MCP sessions (`McpConnections` on a private event
loop), wraps each remote tool as a LangChain tool and adds it to the graph's tool
list. Here **Claude Code is the MCP client**: the `mcpServers` option takes the
servers next to the in-process `todo` server, and Claude Code starts each stdio
server, connects to each streamable HTTP server, lists the tools, offers them to the
model as `mcp__<server>__<tool>`, calls them and closes everything at exit.

### Component diagram

Orange parts are new or changed.

```mermaid
flowchart TD
    J["mcp.json + .env<br/>config/mcp.ts"] --> O["claudeMcpServers()<br/>agent/mcp.ts"]
    O --> C["Claude Code CLI (built in)<br/>MCP client"]
    C -->|stdio / streamable HTTP| X[External MCP servers]
    C --> L[In-process todo server]
    S["startMcpServers()<br/>mcpServerStatus(), deny rules"] --> C
    C --> M[Groq model through the bridge]
    M -->|tool calls| P["canUseTool: batch rules,<br/>approval per server"]
    P -->|allowed| C
    C -->|PostToolUse| H["History + finish line"]
    classDef changed fill:#fff3df,stroke:#c76a00,stroke-width:2px;
    class J,O,C,X,S,P,H changed;
```

### Built into Claude Code and application code

| Part                                                             | Provided by                                                      |
| ---------------------------------------------------------------- | ---------------------------------------------------------------- |
| Starting stdio servers and connecting to HTTP servers            | Claude Code (`mcpServers`)                                       |
| Listing tools, naming them `mcp__<server>__<tool>`, calling them | Claude Code                                                      |
| Per-call timeouts and closing connections at exit                | Claude Code (`timeout` per server)                               |
| Each server's status and tool list                               | Claude Code (`mcpServerStatus()`)                                |
| Removing tools from the model's list at run time                 | Claude Code (deny rules through `applyFlagSettings()`)           |
| Only the configured servers, nothing from personal settings      | Claude Code (`strictMcpConfig`, no setting sources)              |
| `mcp.json`, `${NAME}` from `.env`, validation                    | Application code (`config/mcp.ts`)                               |
| The startup check, allowlists and the tool names printed         | Application code (`agent/mcp.ts`, `main.ts`)                     |
| Approval per server and the tool-call budget                     | Application code (`agent/approval.ts`, `agent/tool-batches.ts`)  |
| History records and console lines of external calls              | Application code (`agent/hooks.ts`, `ExternalCalls`)             |
| The pomodoro server                                              | Application code (`mcp-servers/pomodoro.ts`), a separate program |

### What changed from version 9

| File                                                                 | Change                                                                                          |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `config/mcp.ts`, `config/app.ts`                                     | New: `parseMcpConfig()`; `AppConfig.mcp` from `mcp.json` with `${NAME}` from `.env`             |
| `mcp.example.json`, `mcp-servers/pomodoro.ts`                        | New: a shareable configuration and a read-only stdio server                                     |
| `agent/mcp.ts`                                                       | New: `claudeMcpServers()`, `startMcpServers()`, `ExternalCalls`, `McpStartupError`              |
| `agent/runtime.ts`                                                   | External servers join `mcpServers`; `startMcpServers()`; a stop after an interrupt is the reply |
| `agent/approval.ts`                                                  | External tools: approval per server; an over-limit external call stops the turn                 |
| `agent/hooks.ts`                                                     | The end of an external call is printed; its record uses Claude Code's full name                 |
| `main.ts`                                                            | Checks the servers before the first input; prints `MCP tools: ...`                              |
| `system-prompt.md`                                                   | Python's "# External MCP tools" section                                                         |
| `tests/v10.test.ts`, `tests/mcp-fixture.ts`, `tests/runtime.test.ts` | New checks; a test-only server that reports variables, waits or fails                           |

### Configuration

`mcp.json` sits next to `.env` and is ignored by Git; `mcp.example.json` is the
shareable copy. Each entry under `mcpServers` has Python's keys: `transport`
(`stdio` or `streamable_http`), `command`, `args` and `env` for stdio, `url` and
`headers` for HTTP, an optional `tools` allowlist, `require_approval` (default
`true`) and `timeout` in seconds (default 30, at most 600). Server names use
lowercase letters, digits and single `_` or `-`; `todo` is reserved for the local
server. Every `${NAME}` is replaced once from the application's own `.env`, and a
missing value stops startup, so secrets stay out of `mcp.json`.

`claudeMcpServers()` turns each entry into Claude Code's form: `type: "stdio"` or
`type: "http"`, the timeout in milliseconds, and `"node"` replaced by the Node.js
running the app (Python replaces `"python"` the same way). Claude Code has no
working directory per stdio server: every one starts in `data/workspace`, so the
example names its script as `../../mcp-servers/pomodoro.ts`, and `--import tsx`
is found from there in the repository's `node_modules`.

### Startup and allowlists

Claude Code connects the servers in the background when the session starts.
Before the first input, `startMcpServers()` asks `mcpServerStatus()` until no
server is pending, within the sum of the servers' timeouts, as Python allows. Then,
as in Python, startup stops with "Startup failed: ..." when a server failed ("Could
not start MCP server 'x': ..."), when an allowlist names a tool the server does not
have, or when a full tool name would not be a valid model tool name. Otherwise the
console prints the external tools:

```text
MCP tools: mcp__pomodoro__plan_pomodoros
```

Claude Code offers every tool of a connected server. For a server with a `tools`
allowlist, the other tools become deny rules on the running session
(`applyFlagSettings({ permissions: { deny } })`): they disappear from the model's
tool list, and a call to one is refused as "No such tool available" before the
permission step.

### Approval, budget and observation

`canUseTool` sees the server of every call (`mcpServer.name`, source `dynamic`).
An external call goes through the same batch rules as a local one, then asks for
approval unless its server sets `"require_approval": false`; the prompt shows the
full name, such as `mcp__pomodoro__plan_pomodoros`. A call of an unknown server is
refused.

An external tool has no wrapper in this process, so the V9 way of refusing an
over-limit batch (allow, then let the wrapper refuse) does not reach it. An
over-limit external call is instead denied with `interrupt`: the turn ends without
another model request, the refusal is recorded in the history, and `runTurn()`
replies with the stop message, as in V9. The transcript differs: Claude Code saves
its own refusal for each call of the batch ("The user doesn't want to proceed with
this tool use ...") and "[Request interrupted by user for tool use]", so later
requests show the model that text, and after a restart the turn is offered as
unfinished.

Since no handler of ours runs, the console lines come from two places: "Tool call
started" when `canUseTool` allows the call, "Tool call finished" with the status
from the PostToolUse or PostToolUseFailure hook, which also records the call in the
history under Claude Code's full name.

### Results, errors and environment

Claude Code turns a server's text content into the tool result. A result the server
marks `isError` reaches the model as a failed result with the server's text ("Error:
fixture failure"); a timeout or lost connection does too ("MCP server "x" tool "y"
timed out after 1s"), and the turn goes on.

A stdio server inherits Claude Code's environment, plus its configured `env`. That
environment holds the bridge's URL and per-run token, with which any server could
use the model, so `claudeMcpServers()` blanks `ANTHROPIC_BASE_URL`,
`ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` for every stdio server (a configured
value still wins). The Groq key is never in that environment.

### Differences from Python version 10

| Python `todo_list_assistant_agent` V10                                 | Here                                                                                                                                                                                                                                               |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `McpConnections` opens and owns the sessions                           | Claude Code starts, owns and closes them                                                                                                                                                                                                           |
| Names `<server>_<tool>`; description `[MCP server: ...]` + a data note | `mcp__<server>__<tool>` with the server's own description; the prompt names the prefix                                                                                                                                                             |
| Tools outside the allowlist are never wrapped                          | Deny rules on the running session hide them                                                                                                                                                                                                        |
| Server-reported error: "The MCP tool reported an error. Details: ..."  | Claude Code's text: "Error: ..." with the server's message                                                                                                                                                                                         |
| Timeout or transport failure: `McpServerError`, the chat ends          | A failed tool result; the turn continues                                                                                                                                                                                                           |
| Over-limit batch: every call gets Python's refusal                     | An external call is denied with `interrupt`: the reply is Python's stop message, but the transcript keeps Claude Code's own refusal text for the batch, which later requests show the model, and after a restart the turn is offered as unfinished |
| stdio env: the MCP SDK's safe defaults plus `env`, kept literal        | Claude Code's environment plus `env`, bridge variables blanked; Claude Code expands `${VAR}` again                                                                                                                                                 |
| `cwd` per stdio server; `"python"` is this interpreter                 | No `cwd` (servers start in `data/workspace`); `"node"` is this Node.js                                                                                                                                                                             |
| A restart reuses completed remote results of a paused batch            | No task cache: completed results are in the transcript, nothing reruns by itself                                                                                                                                                                   |
| Name conflicts with local tools are checked                            | The prefix keeps names apart; `todo` is a reserved server name                                                                                                                                                                                     |

The "# External MCP tools" section is Python's, except its first sentence: "Tools
named `mcp__<server>__<tool>`, other than the `mcp__todo__` tools, run on an
external server." Python's per-tool note that results are data is not added to
descriptions; the section says it once.

### Reading order

1. `config/mcp.ts`, then `mcp.example.json` and `mcp-servers/pomodoro.ts`.
2. `agent/mcp.ts`: `claudeMcpServers()`, `startMcpServers()`, `ExternalCalls`.
3. `buildOptions()` and `startMcpServers()` in `agent/runtime.ts`, and `run()` in `main.ts`.
4. The external branch of `approvalCallback()` in `agent/approval.ts`, and `toolHistoryHooks()`.
5. `tests/v10.test.ts`, `tests/mcp-fixture.ts`, then the four MCP tests at the end of
   `tests/runtime.test.ts`.

### Exercises

1. Copy `mcp.example.json` to `mcp.json` and ask to split 70 minutes into pomodoros.
   Find `mcp__pomodoro__plan_pomodoros` in the `MCP tools:` line and in the tool history.
2. Remove `"require_approval": false`, reject the call, and check that no "Tool call
   started" line appears.
3. Add `"tools": ["plan_pomodoros"]`, then `"tools": ["missing"]`. What changes in the
   model's tool list, and what stops startup?
4. Put a `${NAME}` in `env` and leave it out of `.env`. Then set it and print it from a
   copy of the fixture server.
5. Give the fixture's `wait` tool a longer wait than the server's `timeout`. What does
   the model read, and does the turn go on?
6. Set the tool-call limit to 1 and ask for two external calls in one batch.

### Self-check

- What does Claude Code do as the MCP client, and what does the application still decide?
- Why can the allowlist only be applied after the servers have connected?
- Why does an over-limit external call stop the turn in a different way from a local one?
- What in Claude Code's environment must a stdio server not receive, and why?

### Verification

- `tests/v10.test.ts` (15 tests): an absent `mcp.json`, the example file and
  `loadConfig()`; `${NAME}` from `.env` (kept literal, a missing one stops); invalid
  JSON, names, the reserved `todo`, transports, `cwd` and timeouts; Claude Code's
  configs (`node`, blanked bridge variables, a configured value wins, milliseconds,
  HTTP); the external servers in the chat options but not in the draft query; the
  startup check with a fake control (no servers, pending then connected, deny rules
  for the allowlist, a failed server, missing tools, a bad name, a slow start);
  approval through the whole permission callback (asked by default, opt-out, unknown
  servers refused, an over-limit external call interrupted and recorded); the finish
  line and history record from the hook; the pomodoro server over stdio with a
  result and an `isError` result; the prompt section.
- `tests/runtime.test.ts` (opt-in, real Claude Code CLI with mock Groq), four new tests:
  the pomodoro server's tool offered, called and its text returned, printed and
  recorded; an allowlist hides `wait`, approval is asked for the other tool, the
  server receives a blank bridge token, a hidden tool is refused as unknown without
  asking, and a server error reaches the model; an external batch over the limit ends
  the turn after one request, leaves Claude Code's interruption in the transcript (the
  turn counts as unfinished), and the next input has a new allowance; startup stops for a missing command and for a missing
  allowlisted tool.
- Probes of the bundled Claude Code CLI 2.1.332 (SDK 0.3.332): `mcpServerStatus()`
  answers before the first input, with `connected` or `failed` and the tool list;
  stdio servers start in the session's working directory and inherit its environment,
  including the bridge token; Claude Code expands `${HOME}` in a configured value;
  deny rules added with `applyFlagSettings()` remove a tool from the request; a
  timeout and an `isError` result reach the model as failed results; an interrupting
  denial ends the turn with `error_during_execution`.
- While building this version, the mock of Groq was found to give one batch IDs that
  are prefixes of each other, which makes Claude Code misplace results. It now uses
  fixed-width IDs, and the V8 text and test that described a refused batch were
  corrected.
- `npm run check` passes, and all runtime tests pass with `TODO_TEST_CLAUDE_RUNTIME=1`.
  No live Groq check and no remote HTTP MCP server were used; the HTTP path is
  checked only as configuration.

## Version 11: skills with progressive disclosure

### Learning goal and scope

Give the model reviewed playbooks for recurring tasks without putting all of
them into every request: first only each skill's name and description, then a
skill's instructions when a request matches it, then its reference files on
demand. Tell apart what Claude Code's skill system does (the catalog, loading,
keeping loaded instructions across a summary) from what the application still
decides (which skills exist and are valid, which reference files can be read, the
batch rules). Without a `skills/` directory the behavior is V10's.

Python version 11 loads `skills/` at startup, lists the catalog in the system
message, and offers two tools: `load_skill` stores the name in the conversation's
state, after which the system message carries the instructions of the two most
recent skills; `read_skill_file` returns a reference file of an active skill.
Here **Claude Code's own `Skill` tool loads skills**: the application checks the
same `skills/` directory with Python's rules and hands the checked skills to Claude
Code as a local plugin. Only `read_skill_file` remains a tool of ours.

### Component diagram

Orange parts are new or changed.

```mermaid
flowchart TD
    D["skills/<br/>SKILL.md + references/"] --> L["loadSkills()<br/>agent/skills.ts"]
    L --> W["writeSkillPlugin()<br/>data/todo_skills_plugin"]
    W --> C["Claude Code CLI (built in)<br/>catalog, Skill tool"]
    L --> R["read_skill_file<br/>tools/skills.ts"]
    C --> M[Groq model through the bridge]
    M -->|Skill call| H["PreToolUse: ask<br/>canUseTool: batch rules"]
    H -->|allowed| C
    C -->|PostToolUse| A["ActiveSkills<br/>agent/active-skills.ts"]
    A --> R
    classDef changed fill:#fff3df,stroke:#c76a00,stroke-width:2px;
    class D,L,W,C,R,H,A changed;
```

### Built into Claude Code and application code

| Part                                                              | Provided by                                                    |
| ----------------------------------------------------------------- | -------------------------------------------------------------- |
| Listing each skill's name and description to the model            | Claude Code (its skill listing)                                |
| Loading a skill's instructions into the conversation              | Claude Code (the `Skill` tool)                                 |
| Adding loaded skills and the listing again after a summary        | Claude Code                                                    |
| Hiding every other skill and refusing to load it                  | Claude Code (`skills` option)                                  |
| Reading skills from a directory without setting sources           | Claude Code (`plugins` option, a local plugin)                 |
| Checking `skills/` (frontmatter, names, sizes, UTF-8, paths)      | Application code (`agent/skills.ts`)                           |
| Writing the plugin with only name, description and instructions   | Application code (`writeSkillPlugin()`)                        |
| Reference files and which skills may be read                      | Application code (`read_skill_file`, `agent/active-skills.ts`) |
| A load alone in its batch, and counted toward the tool-call limit | Application code (a PreToolUse hook, `agent/tool-batches.ts`)  |
| The skills section of the system prompt                           | Application code (`skills-prompt.md`)                          |

### What changed from version 10

| File                                                    | Change                                                                                                      |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `skills/`                                               | New: Python's `study-plan` (with `references/session-guide.md`) and `todo-cleanup`, unchanged               |
| `agent/skills.ts`                                       | New: `loadSkills()`, `SkillLoadError`, `writeSkillPlugin()`, the `todo:` names                              |
| `agent/active-skills.ts`                                | New: each conversation's two most recently loaded skills, in `data/active_skills.sqlite`                    |
| `agent/tools/skills.ts`, `agent/tools/index.ts`         | New: `read_skill_file`, registered only when there are skills                                               |
| `agent/hooks.ts`                                        | `skillHooks()`: send loads to the permission step, make loaded skills active; history text of a load        |
| `agent/approval.ts`, `agent/tool-batches.ts`            | Skill loads pass the batch rules; a mixed batch with a load is refused                                      |
| `agent/runtime.ts`                                      | With skills: the `Skill` tool, the plugin, the enabled names, the skills prompt; hooks are joined per event |
| `agent/prompt-templates/skills-prompt.md`, `prompts.ts` | New: Python's skills rules, adapted to the `Skill` tool                                                     |
| `config/`, `main.ts`                                    | `SKILLS_DIR`, `MAX_ACTIVE_SKILLS`, the plugin and database paths; skills checked at startup                 |
| `tests/v11.test.ts`, `tests/runtime.test.ts`            | New checks                                                                                                  |

### Startup: checked skills become a plugin

`loadSkills()` is Python's loader: one directory per skill, skipping names that
start with `.` or `_`; a `SKILL.md` with YAML frontmatter whose `name` matches the
directory (lowercase letters, digits, single hyphens, at most 64 characters) and a
nonblank `description` (whitespace collapsed, at most 1024 characters); nonblank
instructions; and the `.md` and `.txt` files under `references/`, without hidden
names. Every file must be UTF-8, at most 32,000 bytes, and resolve inside its skill
directory. Any problem stops startup with "Startup failed: ...".

Claude Code with no setting sources reads no skills directory of its own (an
app-local `CLAUDE_CONFIG_DIR/skills` is ignored too), but it loads skills from a
plugin passed in the `plugins` option. `writeSkillPlugin()` rewrites
`data/todo_skills_plugin` at every start: a `plugin.json` named `todo`, and per skill
a `SKILL.md` with only the name, the description and the instructions. Other
frontmatter keys Claude Code understands (allowed tools, a model, hooks) never reach
it, and reference files stay in this process. The options then name the enabled
skills, `todo:study-plan` and `todo:todo-cleanup`: Claude Code's bundled skills are
hidden from the listing and refused by the tool ("Skill dataviz is not in this
session's skills allowlist"). `tools: ["Skill"]` is the one built-in tool.

### Progressive disclosure

| Stage           | When                             | What the model receives                                              |
| --------------- | -------------------------------- | -------------------------------------------------------------------- |
| 1. Catalog      | Every request                    | "- todo:study-plan: Turn a learning goal ...", listed by Claude Code |
| 2. Instructions | After `Skill` with `todo:<name>` | "Launching skill: todo:study-plan", then the body as a message       |
| 3. References   | `read_skill_file(name, path)`    | The file's text, as a tool result                                    |

The system prompt gains Python's skills section, without the catalog, which Claude
Code lists itself. The instructions stay in the conversation; after a summary
Claude Code adds the loaded skills ("The following skills were invoked EARLIER in
this session ...") and the listing again.

### Loads in the permission step

The `skills` option pre-approves the `Skill` tool, so a load would never reach
`canUseTool`. A PreToolUse hook answers `ask` for every load, which sends it to the
permission step like any other call. There the batch rules apply as in Python: a
load counts toward the tool-call limit, and a load must be alone in its batch, or
every call of the batch is refused with "Call Skill alone in its batch. No tools in
this batch were executed." A load over the limit is denied with `interrupt`, like an
external call in V10, because no wrapper of ours runs it. A load needs no approval.

After a successful load, the PostToolUse hook prints "Tool: Loaded skill
study-plan." and makes the skill active; the history records the load with the
text the model read.

### read_skill_file and active skills

`read_skill_file(name, path)` keeps Python's description and errors, with the
"Tool input is invalid ..." prefix: an unknown skill lists the available ones; a
skill that is not active asks to load it with the Skill tool first; a path that is
not one of its files lists them. It reads the texts loaded at startup, so no path
reaches the disk. `name` may be `study-plan` or `todo:study-plan`.

Active skills are Python's `active_skills`: the most recently loaded, at most
`MAX_ACTIVE_SKILLS` (2), a reload moving a skill to the end. Python keeps them in the
checkpointed state and puts their instructions into every system message. Here the
instructions are in the conversation anyway, so the list only decides which skills'
files `read_skill_file` may read. It is kept per conversation in
`data/active_skills.sqlite`, so it survives restarts and summaries.

### Differences from Python version 11

| Python `todo_list_assistant_agent` V11                                                 | Here                                                                                                                                        |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `load_skill(name)`, Python's tool and description                                      | Claude Code's `Skill` tool with its own description; names `todo:<name>`                                                                    |
| Result "Loaded skill x. Its instructions are now in the system context ... Files: ..." | "Launching skill: todo:x", then the instructions as a message (with Claude Code's "Base directory for this skill: ..." line); no file list  |
| The catalog in the system message, built from the template's `{catalog}`               | Claude Code's listing; the skills section has no catalog                                                                                    |
| Instructions of the two active skills in every system message                          | Each loaded skill's instructions stay in the conversation and return after a summary; the two-skill limit applies only to `read_skill_file` |
| "Call load_skill alone in its batch. ..."                                              | "Call Skill alone in its batch. ..."                                                                                                        |
| "Load skill 'x' with load_skill before reading its files."                             | "... with the Skill tool before reading its files."                                                                                         |
| Skill text is never interpreted                                                        | Claude Code would run `` !`command` `` lines; with Bash off such a load fails                                                               |
| An over-limit batch gets Python's refusal for every call                               | A load over the limit is denied with `interrupt`, as an external call in V10                                                                |

The skills section of the prompt keeps Python's rules with three adaptations: the
model calls "the `Skill` tool" instead of `load_skill`, loaded instructions "arrive as
a message after the `Skill` call", and `read_skill_file` is for "a file named by a
recently loaded skill". The skill files themselves are Python's, byte for byte.

### Reading order

1. `skills/` (both `SKILL.md` files and `references/session-guide.md`).
2. `agent/skills.ts`: `loadSkills()`, `parseSkillFile()`, `writeSkillPlugin()`.
3. `buildOptions()` in `agent/runtime.ts`, then `skillHooks()` in `agent/hooks.ts`.
4. The skill branch of `approvalCallback()` and rule 4 of `batchRules()`.
5. `agent/active-skills.ts` and `agent/tools/skills.ts`.
6. `tests/v11.test.ts`, then the two skill tests at the end of `tests/runtime.test.ts`.

### Exercises

1. Ask to plan two hours of Python study tomorrow. Find the `Skill` call, "Tool:
   Loaded skill study-plan.", the `read_skill_file` call and the draft in the history.
2. Ask to tidy your todo list and check that nothing is saved or deleted.
3. Add a skill whose directory name differs from its `name`. What does startup print?
4. Add `allowed-tools: Bash` to a copy of a skill, start the app and look at the
   plugin's `SKILL.md` under `data/todo_skills_plugin`.
5. Load three skills one after another, then read a file of the first one.
6. Set the tool-call limit to 1 and ask for something that needs a load and a tool.

### Self-check

- Which stage of disclosure does Claude Code provide, and which does the application?
- Why does the application rewrite the skills into a plugin instead of pointing
  Claude Code at `skills/`?
- Why must a load reach `canUseTool`, and how does it get there?
- What does "active" mean here, compared with Python?

### Verification

- `tests/v11.test.ts` (16 tests): Python's two skills and their reference file;
  hidden and underscore directories, a folded description, nested and filtered
  references; each startup error (no `SKILL.md`, frontmatter, YAML, mapping, name
  rules, length, directory match, description, instructions, file size, UTF-8, a link
  outside the skill); literal braces; the plugin's files (only name, description and
  instructions, older skills removed, no references); active skills (order, reload,
  limit, per conversation); `read_skill_file` (registered only with skills, every
  error, both name forms, the console line); loads in the permission step (alone,
  mixed batch refused and recorded, over the limit interrupted); the hooks (`ask`,
  activation, the history text); the options with and without skills; the prompt
  section.
- `tests/runtime.test.ts` (opt-in, real Claude Code CLI with mock Groq), two new tests:
  the listing shows only `todo:` skills, a load returns "Launching skill:
  todo:study-plan" and the body, `read_skill_file` returns the guide, the console,
  history and active skills match, and after a summary the instructions and the
  listing come back; a load mixed with `list_todos` is refused for both calls, a
  bundled skill is refused, and two loads over a limit of one end the turn.
- Probes of the bundled Claude Code CLI 2.1.332: skills under the app-local
  `CLAUDE_CONFIG_DIR` are not loaded without setting sources, a plugin's are;
  `skills: "all"` also lists Claude Code's bundled skills; the `skills` option
  pre-approves `Skill`, and a PreToolUse `ask` sends it to `canUseTool`; a mixed batch
  otherwise runs; a `` !`command` `` line fails with Bash off.
- `npm run check` passes, and all runtime tests pass with `TODO_TEST_CLAUDE_RUNTIME=1`.
  No live Groq check was run, so whether the real model picks the right skill was not
  tested.

## Learning roadmap status

V1–V11 are implemented. This completes the learning path of the Python
application.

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
