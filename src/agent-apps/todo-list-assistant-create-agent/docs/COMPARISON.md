# Learning the createAgent implementation

English | [简体中文](COMPARISON.zh-CN.md) · [Usage](../README.md)

This is a separate implementation for comparison, not a new numbered learning
version and not an in-place replacement of the hand-built graph in
`../todo-list-assistant-agent`.

## What changes

| Responsibility          | Hand-built LangGraph app                         | This app                                                    |
| ----------------------- | ------------------------------------------------ | ----------------------------------------------------------- |
| ReAct loop              | `StateGraph`, nodes, conditional edges           | `createAgent` builds it                                     |
| Fixed resources         | Node constructors                                | Middleware and tool factories                               |
| Dynamic saved context   | Model node                                       | `contextMiddleware` `wrapModelCall`                         |
| Tool execution logging  | Wrappers composed in the tools node              | `toolExecutionMiddleware` `wrapToolCall`                    |
| Approval                | Custom `interrupt` and `{ approved }` resume     | `humanInTheLoopMiddleware` and its `decisions` schema       |
| Compression             | Summarize node and `summary` field; keeps turns  | `summarizationMiddleware`; summary message; keeps messages  |
| Structured draft        | Dedicated draft node                             | Return-direct tool plus `afterAgent` presentation           |
| Budgets                 | Counters in the model and tools nodes            | `wrapModelCall` and `afterModel` in `turnControlMiddleware` |
| Persistent tool history | Tools node returns records                       | History hooks collect ToolMessages into State               |
| Tool sequencing         | Sequential multi-call checkpointed tasks         | One admitted call per model response                        |
| Skills                  | Model node context, tools-node activation update | `skillsMiddleware` plus a `Command` from `load_skill`       |
| MCP tools               | Approval checked inside the tools node           | Same wrappers; names added to the HITL `interruptOn` map    |

`createAgent` still returns a LangGraph graph (reachable as `agent.graph`).
Checkpoints, `thread_id`, `Command({ resume })`, message reducers and `ToolRuntime`
injection all still apply. There is no `nodes/` directory because the factory owns
the nodes; each middleware factory groups the hooks of one responsibility.

## Control flow

A conceptual flow, not a list of registered node names:

```mermaid
flowchart TD
    U[Console input and counter reset] --> B[Collect tool history]
    B --> S[Built-in summary check]
    S --> W[Model-call limit check in wrapModelCall]
    W -->|limit reached| Q[Fixed stop reply]
    W --> M[Main model with fresh todo, draft and skill context]
    M --> C[Count response and admit one tool request]
    C -->|Ordinary reply| E[Finish]
    C -->|Several requests within budget| R[Decline batch; jump back to model]
    R --> W
    C -->|Budget exceeded| Q
    Q --> E
    C -->|Protected tool| H[Built-in HITL interrupt]
    H -->|Approved| T[Observed tool execution]
    H -->|Rejected| X[Declined ToolMessage; jump back to model]
    X --> W
    C -->|Unprotected tool| T
    T -->|Ordinary result| B
    T -->|Draft Command and returnDirect| D[One prepared proposal reply]
    D --> E
    E --> F[Collect final tool history and persist State]
```

## Differences from LangChain Python

The behavior above matches the Python application. LangChain JS 1.x differs in five
places; each is handled in code and covered by tests:

1. **`jumpTo: "model"` skips `beforeModel`.** In JS, a jump to the model goes
   straight to the model node. The model-call limit therefore lives in
   `turnControlMiddleware.wrapModelCall`, which wraps every model request, instead
   of a `beforeModel` hook. History collection is unaffected because it also runs in
   `afterAgent`.
2. **`returnDirect` applies only to non-error tool results.** Python ends the loop
   after a return-direct tool regardless of status. So the draft tool completes its
   call with status `success` even when the candidate is rejected; `todo_draft:
null` and the reply text carry the failure. Invalid draft arguments are input
   errors and go back to the model for correction.
3. **Hook nodes write back every field their middleware declares.** A JS hook node
   returns `{ ...declaredFields, ...hookResult }`. Declaring a reducer field that the
   hook does not return would append its whole value again. Each middleware therefore
   declares only the fields it reads or writes (`TurnControlState`, `HistoryState`
   and so on in `agent/state.ts`), while `createAgent` receives the full
   `AgentState`.
4. **`agent.invoke()` resubmits the saved State.** With middleware configured, JS
   `invoke` sends the checkpointed values together with the new input, so reducers
   see existing values again. The `tool_history` reducer skips exact repeats (each
   record has a millisecond timestamp); the `active_skills` reducer is already
   idempotent.
5. **The summary message reuses an ID.** The JS summarizer clears the messages and
   inserts one summary message carrying the first removed message's ID, marked with
   `additional_kwargs.lc_source = "summarization"`. The console detects compaction
   from that marker as well as from removed IDs.

Also note: `ReactAgent.getState()` is internal in JS, so the console reads state
through `agent.graph.getState(config)`, and `createAgent` sets `AIMessage.name` to the
agent name, so the limit reply is marked through `additional_kwargs`.

## Things to try

- Ask for two saves in one sentence and watch the first batch be declined before
  the model reissues single calls.
- Reject a deletion and ask which tools ran: the rejection is in the history.
- Compare `agent/agent.ts` with `../todo-list-assistant-agent/agent/graph.ts`: the
  same behavior, expressed as middleware instead of nodes and edges.
