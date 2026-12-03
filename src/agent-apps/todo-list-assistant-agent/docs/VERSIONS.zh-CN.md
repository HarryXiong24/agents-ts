# 版本学习指南（TypeScript）

[English](VERSIONS.md) | 简体中文

## 版本总览

| 版本        | 新增或变化                                      | 学习重点                                               |
| ----------- | ----------------------------------------------- | ------------------------------------------------------ |
| V1          | 终端对话、时间/计算器工具、最小 ReAct 循环      | 模型/工具节点、条件边、消息历史                        |
| V2          | 三字段待办与保存/更新/删除工具                  | 工具 schema、校验、持久业务数据                        |
| V3          | SQLite 待办存储；图组装与提示词模板拆成独立模块 | SQL 增删改查、事务、模块边界                           |
| V4          | SQLite 检查点、对话菜单、失败后续跑             | 消息 reducer、checkpointer、`thread_id`                |
| V5          | 滚动摘要与本地配置                              | 上下文压缩、完整轮次、`RemoveMessage`                  |
| V6          | 工具历史 reducer、历史查询、`agent/` 目录       | State 局部更新、`ToolRuntime`、模型读取 State          |
| V7          | 工具观察、人工审批、按调用保存检查点的 task     | 包装组合、`interrupt`、`Command({ resume })`、`task()` |
| V8          | 结构化待办草案与业务校验                        | JSON 输出与本地校验、草案与已存数据分离                |
| V9          | 每轮模型/工具限额与错误分类                     | State 计数、消息配对、已知错误与运行错误               |
| V10         | 在现有图中接入 MCP 服务器                       | 协议与工具、资源生命周期、外部错误                     |
| V11（当前） | 本地技能与渐进式披露                            | 固定注册表与 State、artifact、reducer、模型上下文      |

版本边界沿用 `agents` 仓库中 `src/agent_apps/todo_list_assistant_agent` 的 Python
学习指南。TypeScript 移植版直接实现到**第 11 版**，早期版本没有单独可运行的目录。下面每节
说明该版本新增的组件以及它们在当前 TypeScript 源码中的位置，便于按 Python 应用的成长顺序
阅读代码。

图中展示组件与数据流。标"node"的是图节点；辅助函数、工具、reducer、State 字段和存储都
不是节点。第 1-4 版有模型节点和工具节点，第 5 版加入摘要节点，第 8 版加入草案节点。第 7 版
只在工具节点内部加入包装，不新增节点。

## 第 1 版：终端对话与最小 ReAct

**目标。** 理解最小的 Agent 循环：模型要么直接回答，要么请求工具，工具结果再交回模型。

**组件。** `agent/tools/time.ts`、`agent/tools/calculator.ts`、`agent/nodes/model.ts`
（`ModelNode`、`routeAfterModel`）、`agent/graph.ts`、`console.ts`。

```mermaid
flowchart LR
  U[终端输入] --> M[model node]
  M -->|tool_calls| T[tools node]
  T --> M
  M -->|普通回复| E[END]
```

**阅读顺序。** 工具定义（`tool()` 加 zod schema 和描述）→ `graph.ts` 中的
`model.bindTools(tools)` → `routeAfterModel` → `addConditionalEdges`。

**练习。** 让它做两步计算，观察两条工具输出；问 "What time is it?"；从 `createTools()`
去掉一个工具，看模型是否不再使用它。

**验证。** `npm run test:agent` 用假模型覆盖这个循环；打印的 `Tool:` 行说明实际运行了哪些工具。

## 第 2 版：待办与保存/删除工具

**目标。** 给 Agent 三字段的业务数据，以及模型必须遵守 schema 的工具。

**组件。** `agent/tools/todos.ts`（`save_todo`、`delete_todo`、`list_todos`）、
`agent/errors.ts`、`agent/memory.ts` 中的校验。

```mermaid
flowchart LR
  M[model node] -->|save_todo / delete_todo| T[tools node]
  T --> V[validateTodo] --> S[(待办存储)]
  T --> M
```

**阅读顺序。** `save_todo` 的 zod schema（`minutes: z.int()`）→ 工具描述 →
`validateTodo()`/`validateTodoKey()`。

**练习。** 用不同时长两次保存同名同日期的待办；再换一个日期保存；尝试小数时长并阅读工具错误。

**验证。** `storage-and-config.test.ts` 检查更新、删除，以及 `InputTypeError` 与
`InputValueError` 的区分。

## 第 3 版：SQLite 存储与模块边界

**目标。** 用 SQLite 取代文件存储，并把图组装和提示词拆成独立模块。

**组件。** `agent/memory.ts` 中的 `TodoStore`（每次操作一个连接、一个事务，`CHECK` 约束，
`ON CONFLICT ... DO UPDATE`）、`agent/prompts.ts`、`agent/prompt-templates/`、`agent/graph.ts`。

```mermaid
flowchart LR
  M[model node] --> P[buildSystemPrompt] --> L[TodoStore.loadTodos]
  T[tools node] --> W[TodoStore.saveTodo / deleteTodo]
  L & W --> DB[(data/todos.sqlite)]
```

**阅读顺序。** `TodoStore.connect()` → `saveTodo()` → `buildSystemPrompt()` →
`todo-list-prompt.md`。

**练习。** 用 `sqlite3` 打开 `data/todos.sqlite` 查看表；修改模板文字，确认只影响模型上下文。

**验证。** 存储测试使用临时数据库文件。

## 第 4 版：持久对话

**目标。** 按 `thread_id` 保存每个对话，启动时列出对话，并续跑中断的轮次。

**组件。** `main.ts` 中的 `SqliteSaver`、`agent/checkpoints.ts`（`listThreads`）、
`console.ts` 中的 `selectThread()` 和 `chat()`、`agent/state.ts` 中的消息 reducer。

```mermaid
flowchart LR
  C[终端菜单] -->|thread_id| G[编译后的图]
  G <--> CP[(data/todo_checkpoints.sqlite)]
  C -->|getState().next| R[续跑未完成轮次]
```

**阅读顺序。** `main()` → `listThreads()` → `selectThread()` → `chat()`，其中
`graph.getState(config).next` 决定续跑还是读取新输入。

**练习。** 创建两个对话并来回切换；在模型调用期间停止进程再重启，终端会续跑该轮。

**验证。** `approval-and-console.test.ts` 用同一个检查点文件，在服务商失败后续跑轮次。

## 第 5 版：滚动摘要

**目标。** 通过摘要较早的完整轮次，让上下文保持有界。

**组件。** `agent/nodes/summarize.ts`（`SummarizeNode`、`olderMessagesToSummarize`、
`summarizeConversation`）、State 中的 `summary`、`config/agent.ts` 中的
`summaryTriggerTokens`/`summaryKeepTurns`。

```mermaid
flowchart LR
  S[START] --> Z[summarize node] --> M[model node]
  Z -->|summary + RemoveMessage| ST[(State)]
```

**阅读顺序。** `estimateHistoryTokens` → `olderMessagesToSummarize`（不拆开工具调用和结果）→
更新 `{ summary, messages: removals }`。

**练习。** 调低 `summaryTriggerTokens` 并持续对话，直到终端打印 "Context: Earlier
conversation summarized"；查看保留了哪些消息。

**验证。** `graph.test.ts` 检查摘要文本、保留轮次、配对规则，以及空摘要时保留原消息。

## 第 6 版：State 更新与工具历史

**目标。** 加入自定义 reducer，并让工具读取 State。

**组件。** `agent/state.ts` 中的 `ToolCallRecord`、`addToolHistory` 和 `tool_history`
的 `ReducedValue`；`ToolsNode.tools()` 中生成记录；`agent/tools/history.ts` 读取
`runtime.state`。

```mermaid
flowchart LR
  T[tools node] -->|"{ tool_history: newRecords }"| R[addToolHistory reducer]
  R --> ST[(State)]
  H[get_tool_history] -->|runtime.state| ST
```

**阅读顺序。** `addToolHistory` → `tools()` 中生成记录的循环 → `getToolHistory` 及其
`ToolRuntime` 参数。

**练习。** 运行几个工具后询问运行过哪些工具；让另一个工具与 `get_tool_history` 同批调用，
观察它的记录要到之后才出现。

**验证。** `graph.test.ts` 检查记录的工具名，以及查询历史本身不被记录。

## 第 7 版：工具中间件与人工审批

**目标。** 观察每次工具执行，让受保护的调用暂停等待人工审批，并把每个调用做成可持久的
检查点 task。

**组件。** `agent/middleware/approval.ts`（`interrupt()`）、
`agent/middleware/tool-execution.ts`（`observeToolCall`、`handleToolError`）、
`agent/middleware/index.ts`（审批包在观察外层）、`agent/nodes/tools.ts` 中的
`task("execute_tool")` 与 `runTool()`、`console.ts` 中的 `reviewApprovals()`。

```mermaid
flowchart LR
  T[tools node] --> K["task execute_tool（每个调用）"]
  K --> A[approveToolCall] -->|interrupt| C[终端 y/n]
  C -->|"Command({ resume })"| A
  A --> O[observeToolCall] --> R[runTool]
```

**阅读顺序。** `toolCallMiddleware` → `approveToolCall` → `observeToolCall` → `runTool` →
`executeToolCall` → `ToolsNode` 构造函数里的 `task`。

**练习。** 删除一条待办，先拒绝再批准；把保存和删除放在同一批，重启后批准，确认保存只执行一次。

**验证。** `approval-and-console.test.ts` 覆盖批准/拒绝、已完成调用的检查点重放、无效的
续跑值，以及跨终端会话的待审批请求。

## 第 8 版：结构化待办草案

**目标。** 把模型生成的提案与已保存数据分开，并做本地校验。

**组件。** `agent/schemas.ts`（`TodoDraftRequest`、`TodoDraft`）、`agent/tools/draft.ts`
（content 与 artifact）、`agent/nodes/draft.ts`（`generateDraft`、`validateDraft`、
`DraftNode`）、`routeAfterTools`。

```mermaid
flowchart LR
  M[model node] -->|单独调用 generate_todo_draft| T[tools node]
  T -->|artifact: 请求| D[draft node]
  D -->|JSON 模式 + zod + validateDraft| ST["State.todo_draft"]
  D --> E[END，一条回复]
```

**阅读顺序。** 草案工具的 artifact → `routeAfterTools` → `generateDraft` → `validateDraft`
→ 固定回复文本。

**练习。** 先请求一份草案，再要求保存它；给一个不可能满足的预算，阅读失败回复。

**验证。** `graph.test.ts` 检查合格草案、超预算候选、错误 JSON、只有草案调用使用 JSON 模式，
以及不会保存任何数据。

## 第 9 版：调用限额与错误处理

**目标。** 给每个用户轮次设上限，并对错误分类。

**组件。** State 中的 `model_calls_this_turn` 与 `tool_calls_this_turn`；`ModelNode.model`
和 `ToolsNode.tools` 中的限额检查；`handleToolError`；`console.ts` 中的 `reportFailure()`
与 `describeApiError()`；`config/model.ts` 中的 `maxRetries`。

```mermaid
flowchart LR
  M[model node] -->|达到上限| F[固定回复] --> E[END]
  T[tools node] -->|批次超预算| X[错误 ToolMessage + 固定回复] --> E
```

**阅读顺序。** `chat()` 中的计数重置 → `ModelNode.model` → `ToolsNode.tools` →
`handleToolError` → `reportFailure`。

**练习。** 把 `maxToolCallsPerTurn` 改为 1，然后要求保存两条；把 `GROQ_BASE_URL` 指向关闭的
端口，查看连接错误提示。

**验证。** `graph.test.ts` 检查两种限额，以及存储故障会继续抛出而不是变成工具结果。

## 第 10 版：MCP 工具

**目标。** 在同一张图中使用外部 MCP 服务器的工具，沿用同样的审批与限额。

**组件。** `config/mcp.ts`（schema、`${NAME}` 替换、`serverConnection`）、`agent/mcp.ts`
（`McpConnections`、`resultToText`、`McpServerError`、`McpToolError`）、
`mcp-servers/pomodoro.ts`、`main.ts` 中的启动逻辑。

```mermaid
flowchart LR
  CFG[mcp.json + .env] --> MC[McpConnections.open]
  MC -->|stdio / streamable HTTP| S[MCP 服务器]
  MC -->|"server_tool 包装"| G[图中的工具]
  G --> A[除非 require_approval 为 false，否则审批]
```

**阅读顺序。** `parseMcpConfig` → `McpConnections.open` → `wrapRemoteTool` → 针对
`metadata.mcp_server` 的审批判断 → `main.ts` 中的 `connections.close()`。

**练习。** 把 `mcp.example.json` 复制为 `mcp.json`，请求一份番茄钟计划；把
`require_approval` 设为 `true` 并批准调用。

**验证。** `skills-and-mcp.test.ts` 通过 stdio 启动真实的本地番茄钟服务器，检查结果、
`isError` 处理、审批和启动失败。

## 第 11 版：技能与渐进式披露

**目标。** 随应用提供可复用的操作手册，但不把全文塞进每次调用。

**组件。** `agent/skills.ts`（加载与校验）、`agent/prompts.ts` 中的 `buildSkillsPrompt`、
`agent/tools/skills.ts`（`load_skill` 的 artifact、`read_skill_file`）、`active_skills`
reducer、`ToolsNode.tools` 中的激活更新、`ModelNode.model` 中的目录。

```mermaid
flowchart LR
  REG[启动时的技能注册表] --> M[model node：目录 + 已激活指令]
  M -->|单独调用 load_skill| T[tools node]
  T -->|"artifact skill_name"| R[active_skills reducer]
  R --> M
```

**阅读顺序。** `loadSkills` → `buildSkillsPrompt` → `load_skill` → `tools()` 中的
`loaded` 名称 → `addActiveSkills` → `read_skill_file`。

**练习。** 请求一份学习计划，观察 `load_skill`、`read_skill_file`、`generate_todo_draft`
依次运行；新增第三个技能，确认它出现在目录中。

**验证。** `skills-and-mcp.test.ts` 检查格式错误的技能、加载前后的披露、参考文件读取规则，
以及混合批次被拒绝。

## 记录后续版本

在总览表追加一行，并新增一节，包含同样的部分：目标、组件、结构图、阅读顺序、练习和验证。
中英文指南保持同步。
