# Version Learning Guide

English | [简体中文](VERSIONS.zh-CN.md) · [Usage](../README.md)

## Version overview

This application rebuilds every feature of the Python
`src/agent_apps/todo_list_assistant_agent` (the hand-built LangGraph todo
assistant) with the Claude Agent SDK and a Groq model, following that
application's learning path version by version. The last column says what Claude
Code already provides for that version; everything else is application code.

| Version      | What is added (same as the Python learning path)                      | Learning focus here                            | Built into Claude Code                                                                                         |
| ------------ | --------------------------------------------------------------------- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| V1           | Console chat, time/calculator tools, minimal ReAct loop               | SDK session and in-process tools               | The ReAct loop, tool dispatch and in-session message history                                                   |
| V2           | Three-field study plans, save/update/delete tools, a JSON file        | Fresh data without rebuilding the prompt       | The `UserPromptSubmit` hook event; storage and tools are app code                                              |
| V3           | SQLite study plan storage (module boundaries already in place)        | Tables, transactions and connections           | Nothing: storage is application code                                                                           |
| V4 (current) | Saved conversations, a conversation menu, carrying on after a failure | Sessions instead of checkpoints                | Session transcripts, `resume`, `sessionId`/`title`, `listSessions`; no automatic continuation of a failed turn |
| V5           | Rolling summaries of older turns                                      | Runtime-owned compaction                       | Automatic context compaction (no custom 500-token threshold)                                                   |
| V6           | Tool execution history and a history lookup tool                      | Hooks as the place to observe tools            | `PostToolUse` / `PostToolUseFailure` hook events; records are app code                                         |
| V7           | Tool observation and human approval                                   | Permission order and in-turn approval          | `canUseTool` permission callback and `PreToolUse` hooks                                                        |
| V8           | Structured todo drafts with business validation                       | Structured output versus local validation      | `outputFormat` JSON Schema output; business checks are app code                                                |
| V9           | Per-turn model/tool limits, error classification, SDK retries         | Bounds the CLI owns versus bounds the app owns | `maxTurns` and request retries; the tool quota is a hook in app code                                           |
| V10          | MCP servers from a local `mcp.json`                                   | Handing MCP connections to Claude Code         | Claude Code is the MCP client (stdio and HTTP)                                                                 |
| V11          | Skills with progressive disclosure                                    | Native skill discovery                         | Skill catalog, on-demand loading and the `Skill` tool                                                          |

Each version is built only when the user asks for it. Rows after V4 describe the
planned mapping and are not implemented yet; their "built in" notes are checked
again when the version is built.

The running code is **version 4**. Code, prompts, tool descriptions and terminal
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

## Learning roadmap status

V1–V4 are implemented. V5–V11 follow the Python application's learning path and are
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
