# 待办助手 Agent（TypeScript）

[English](README.md) | 简体中文

基于 LangGraph.js 的终端待办助手 Agent。它包含七个基础本地工具、可选的技能工具与 MCP
工具、四个图节点、滚动对话摘要、SQLite 检查点、SQLite 待办存储，以及一个保留最近工具
调用结果（含被拒绝请求）的自定义 State reducer。每条待办恰好有三个字段：`project`（名称）、
`minutes`（预计时长）和 `date`（计划日期）。

本应用是 `agents` 仓库中 Python 应用 `src/agent_apps/todo_list_assistant_agent` 的
TypeScript 移植版。工具名、工具契约、提示词、State 字段、审批顺序、限额和存储布局与
Python 版一致；运行时的差异见 [TypeScript 说明](#typescript-说明)。本 README 介绍当前
用法与设计；[学习指南](docs/VERSIONS.zh-CN.md) 记录学习路线。

代码注释、工具描述、提示词和终端文案使用英文。助手默认用英文回复，用户明确要求时可以
改用其他语言。

| 工具                             | 用途                                       |
| -------------------------------- | ------------------------------------------ |
| `get_current_time`               | 读取本机本地日期和时间                     |
| `calculate`                      | 加、减、乘、除两个数                       |
| `save_todo`                      | 新增待办，或更新同名同日期待办的预计时长   |
| `delete_todo`                    | 经人工审批后删除匹配的待办                 |
| `list_todos`                     | 查询已保存的待办，可按名称/日期精确筛选    |
| `generate_todo_draft`            | 在日期和总时长内为指定任务请求未保存的安排 |
| `get_tool_history`               | 读取当前对话保留的最近工具执行记录         |
| `load_skill` / `read_skill_file` | 注册技能后，加载随附的操作手册并读取参考   |
| `<server>_<tool>`                | 调用配置的 MCP 服务器，默认需要审批        |

## 待办字段与存储

待办跨重启保留，并由本应用内的所有对话共享。每个对话各自保存消息、摘要和工具执行记录。

| 存储字段  | 含义                          |
| --------- | ----------------------------- |
| `project` | 待办名称                      |
| `minutes` | 预计时长，1 到 1440 的整数    |
| `date`    | 计划日期，格式为 `YYYY-MM-DD` |

保存时三个字段都必填。保存工具要求 `minutes` 为整数；布尔值、数字字符串和小数会被拒绝
而不是转换。JSON 只有一种数字类型，所以 `30.0` 到达时就是整数 `30`。没有完成/状态字段：
说某条待办"完成了"不会删除它，也不会标记完成。同名同日期保存只更新时长；改名或改日期会
新增一条记录。

待办记录使用 `data/todos.sqlite`、`todos` 表和 `TodoItem` 类型。`agent/memory.ts` 中的
`TodoStore` 提供 `loadTodos()`、`saveTodo()` 和 `deleteTodo()`；面向模型的工具在
`agent/tools/`。对话和摘要使用 `data/todo_checkpoints.sqlite`。两个文件都放在本应用自己的
`data/` 目录中，Git 会忽略它。

## 运行

要求 Node.js 22 或更高版本。在仓库根目录安装一次依赖：

```bash
npm install
```

模型配置放在本应用自己的 `.env` 中（与 `main.ts` 同目录）。复制
[`.env.example`](.env.example) 为 `.env` 并填写 API key：

```dotenv
GROQ_API_KEY=your-api-key
AGENT_MODEL=openai/gpt-oss-20b
GROQ_BASE_URL=https://api.groq.com
```

在仓库根目录启动：

```bash
npm run todo-agent
```

每次启动都会显示对话菜单：

```text
Conversations
1. home-todos
2. work-todos
0. New conversation
Type 'exit' to quit.
Choose a conversation:
```

输入编号选择已有对话，或输入 `0` 并为新对话命名。新对话在发送第一条消息后才会保存。
浏览菜单和退出不需要 API key。名称就是内部的 `thread_id`，区分大小写；首尾空白会被去掉，
空名称或已存在的名称会被拒绝。

输入 `exit` 或 `quit`，或按 Ctrl+C、Ctrl+D 退出。Agent 运行中按 Ctrl+C 会中止本次调用；
已完成的步骤保留在检查点里，下次启动会继续未完成的轮次。模型配置只从本应用的 `.env`
读取，与当前工作目录无关。解析时不修改 `process.env`，也不展开 `${...}` 引用；同名的
shell 变量不会被使用。

终端用 Node 的 `readline` 读取输入，按完整 Unicode 字符编辑。它的行历史与保存的对话无关。

本应用与 create_agent 版本互相独立：各有自己的启动命令、`.env`、`mcp.json`、技能和
`data/` 目录。

## 试三段对话

普通对话不需要工具：

```text
You: Hello, help me organize my errands.
Assistant: ...
```

算术可能需要多次工具调用：

```text
You: If I have seven tasks taking 45 minutes each, how many hours is that? Calculate step by step.
Tool: Calculating 45 multiply 7.
Tool: Calculating 315 divide 60.
Assistant: That is 315 minutes, or 5.25 hours.
```

以上是示意，实际措辞和调用顺序取决于模型。对话历史让模型能复用前一轮的信息；问 "What
time is it?" 可以看到时间工具，它返回 `YYYY-MM-DD HH:MM:SS`。

## 一次读一块

1. `agent/tools/`：`tool()`、zod schema 和描述如何把函数暴露给模型。
2. `config/` 和 `agent/model.ts`：先读配置，再创建模型。
3. `agent/memory.ts` 和 `agent/prompts.ts`：待办如何存储并放入系统提示词。
4. `agent/middleware/`：围绕单次调用的审批、观察和错误格式化。
5. `agent/state.ts` 和 `agent/nodes/tools.ts`：工具节点如何返回新记录、reducer 如何合并。
   再读 `agent/nodes/model.ts`、`agent/nodes/summarize.ts` 和 `agent/graph.ts` 看循环与路由。
6. `agent/checkpoints.ts`、`terminal.ts` 和 `console.ts`：对话菜单和带 `thread_id` 的聊天循环。
7. `agent/schemas.ts` 和 `agent/nodes/draft.ts`：结构化输出、用户约束校验、保存在检查点中的
   提案，以及唯一的最终回复。
8. `main.ts`：启动顺序和资源生命周期。

核心循环：

```text
用户输入 -> 摘要检查 -> 模型节点
              |-- 普通工具调用 -> 工具节点 -> 模型节点
              |-- 草案请求 -> 工具节点 -> 草案节点 -> END
              |-- 自然回复 -> END -> 等待用户输入
```

`bindTools()` 向模型暴露工具名、schema 和描述。模型只返回请求；工具节点执行它并把
ToolMessage 送回模型。模型不一定完全遵守指令，打印出的工具行才是实际执行的内容。

## 技能

技能是 `skills/<name>/SKILL.md` 中可信的操作手册：YAML frontmatter 含与目录同名的 `name`
和 `description`，其后是 Markdown 指令。`references/` 下可选的 `.md`/`.txt` 文件作为只读
文本加载；脚本和资源文件从不加载或执行。`agent/skills.ts` 在启动时一次性加载所有技能，
格式错误的技能会让启动失败。

| 技能           | 用途                                                 |
| -------------- | ---------------------------------------------------- |
| `study-plan`   | 把学习目标拆成命名的学习时段，并请求一份未保存的草案 |
| `todo-cleanup` | 检查重复和过载的日期，只给建议、不改动数据           |

渐进式披露让上下文保持精简。每次模型调用都能看到每个技能的名称和描述；`load_skill`
成功后，之后的调用会在 "Active skill instructions" 下看到它的完整指令。`load_skill`
必须单独成批，随后由工具节点把名称写入 `active_skills`（最多两个，最新的在最后）。
`read_skill_file` 只能从预加载的映射中读取已激活技能的参考文件。技能文本只是指导，
不能绕过审批、校验或限额。

## MCP 服务器

把 [`mcp.example.json`](mcp.example.json) 复制为 `mcp.json`（Git 忽略）即可添加外部工具。
示例启动本应用自带的番茄钟服务器：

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

| 字段               | 含义                                                     |
| ------------------ | -------------------------------------------------------- |
| `transport`        | `stdio`（默认）或 `streamable_http`                      |
| `command` / `args` | stdio 程序和参数；字面值 `node` 表示当前运行的 Node 程序 |
| `env`              | stdio 服务器的额外变量；否则只得到安全的默认变量         |
| `cwd`              | stdio 工作目录；相对路径以本应用目录为基准               |
| `url` / `headers`  | streamable HTTP 地址和请求头                             |
| `tools`            | 可选，服务器工具名的白名单                               |
| `require_approval` | 每次调用前在终端审批；默认 `true`                        |
| `timeout`          | 连接和每次调用的秒数；默认 30，最大 600                  |

服务器名只用小写字母、数字和单个 `_`/`-` 分隔，每个远端工具变成 `<server>_<tool>`。
与本地工具重名会让启动失败。任意字符串里的 `${NAME}` 只从本应用的 `.env` 解析。stdio
服务器不经过 shell 启动，解析后的值按字面传递。

`agent/mcp.ts` 在启动时打开所有服务器，整个聊天期间保持会话，退出时关闭。任一服务器
启动失败都会停止启动。服务器报告的工具错误（`isError`）变成给模型的错误 ToolMessage；
断线或超时会结束本轮并提示。结果被压平成文本，作为数据而不是指令。

## 持久对话

`@langchain/langgraph-checkpoint-sqlite` 的 `SqliteSaver` 按 `thread_id` 保存每个对话。
每次启动菜单都会列出已保存的对话。如果上次运行停在轮次中途，终端会先续跑它再等待新输入；
有待审批的请求时先显示审批。

## 待办安排草案

`generate_todo_draft` 校验互不相同的任务名、一个日期和总预算（1-1440 分钟，且每个任务至少
一分钟），并且必须单独成批。工具节点先清掉旧提案，草案节点再让模型返回一个 JSON 对象
（Groq JSON 模式），用 zod 校验，检查每个任务恰好出现一次、日期一致、总时长不超预算，最后用
一条固定回复结束本轮。合格的提案保存在 `todo_draft`，不会写入待办数据库。不合格的候选只会
被报告，不保存，也不自动重试。

## 每轮的模型与工具限额

| 设置（`config/agent.ts`） | 默认 | 含义                                |
| ------------------------- | ---- | ----------------------------------- |
| `maxModelCallsPerTurn`    | 6    | 每个用户轮次完成的 ReAct 模型调用数 |
| `maxToolCallsPerTurn`     | 8    | 每个用户轮次的单个工具请求数        |
| `recursionLimit`          | 20   | 每次调用的图步数                    |
| `summaryTriggerTokens`    | 500  | 触发摘要的近似历史大小              |
| `summaryKeepTurns`        | 2    | 除当前轮外原样保留的完整轮次        |
| `toolHistoryLimit`        | 10   | 每个对话保留的工具记录数            |
| `maxActiveSkills`         | 2    | 每个对话保留的激活技能名数          |

会超出工具预算的批次会在任何副作用或审批提示之前被整批拒绝：每个调用都得到错误结果，
本轮以固定回复结束。模型调用达到上限时，模型节点直接返回固定回复，不再请求服务商。
新的终端输入会重置两个计数；续跑则保留原有计数。

## 错误处理与模型 SDK 重试

只有已知的输入错误会变成模型能纠正的工具结果：zod 参数校验失败、校验抛出的
`InputValueError`/`InputTypeError`，以及 MCP 的 `isError` 结果。数据库故障、服务商错误、
MCP 连接故障和程序错误会继续抛出；终端为已知类型打印提示并结束聊天，检查点保留。
`maxRetries: 1` 让 LangChain 对失败的模型请求再试一次；没有额外的节点或工具重试循环。

## 滚动对话摘要

每个新轮次第一次调用模型之前，摘要节点用 `countTokensApproximately` 估算历史大小。超过
阈值时，它摘要较早的完整轮次（从不拆开工具请求和结果），把文本存入 `summary`，并用
`RemoveMessage` 删除被摘要的消息。旧检查点仍留在数据库里。摘要为空或被截断时，本轮停止，
原消息保留。

## State 与工具执行历史

| 字段                                             | 更新规则                                   |
| ------------------------------------------------ | ------------------------------------------ |
| `messages`                                       | 消息 reducer：追加、按 ID 替换、删除       |
| `summary`                                        | 由摘要节点替换                             |
| `tool_history`                                   | reducer 追加新记录并保留最近十条           |
| `todo_draft`                                     | 由工具节点和草案节点替换                   |
| `model_calls_this_turn` / `tool_calls_this_turn` | 替换为新的总数                             |
| `active_skills`                                  | reducer 把重新加载的名称移到最后，保留两个 |

每条记录有 `tool_name`、`tool_args`、`result` 和 `timestamp`（带 UTC 偏移的本地时间）。
查询历史本身不会被记录。

## 人工审批与工具观察

`delete_todo` 以及 `require_approval: true` 的服务器上的 MCP 工具，在运行前调用 LangGraph
的 `interrupt()`。检查点保存待审批的请求；终端显示它，并用
`new Command({ resume: { [id]: { approved } } })` 续跑。审批包在观察外层，所以执行计时
只在审批之后开始。每次调用都会打印名称、ID、状态和耗时。

### 保存在检查点中的工具调用

工具节点把每个调用作为 LangGraph 的 `task("execute_tool", ...)` 依次运行。当批次中靠后的
调用因审批暂停时，同批已完成的调用续跑时不会重跑，而是从检查点读取结果；被暂停的任务本身
会从头重新开始。

## 项目结构

```text
todo-list-assistant-agent/
  main.ts                 启动与资源生命周期
  console.ts              菜单、聊天循环、审批提示、错误提示
  terminal.ts             带缓冲和 Ctrl+C 处理的 readline 输入
  config/                 .env、Agent 设置、模型设置、mcp.json 解析
  agent/
    graph.ts              StateGraph 组装、边、编译
    state.ts              AgentState 与 reducer
    nodes/                model、tools、summarize、draft 节点
    middleware/           审批、观察、错误格式化
    tools/                本地工具与 createTools()
    memory.ts             TodoStore（SQLite）
    checkpoints.ts        检查点文件与对话列表
    mcp.ts                MCP 会话与远端工具包装
    skills.ts             技能加载
    prompts.ts            提示词模板与构建函数
    prompt-templates/     发给模型的 Markdown
  mcp-servers/pomodoro.ts 示例 stdio MCP 服务器
  skills/                 随附技能
  tests/                  离线测试
```

## TypeScript 说明

- **工具调用包装**：LangGraph.js 的 `ToolNode` 没有 `wrapToolCall` 钩子，错误处理也只有
  全开或全关。因此工具节点自己在单次调用的 `runTool()` 外组合审批、观察和错误格式化，
  `runTool()` 构造的 `ToolRuntime` 与 `ToolNode` 注入的相同。
- **MCP**：Node 的会话和图代码运行在同一个事件循环上，不需要私有循环或线程；会话在
  `finally` 中关闭。
- **草案 JSON 模式**：LangChain JS 的 `includeRaw` 不报告解析错误，所以草案节点用
  `response_format: json_object` 调用模型，再自己用 zod 校验文本。
- **State**：用带 `MessagesValue` 和 `ReducedValue` 的 `StateSchema` 代替 `MessagesState`
  和 `Annotated` reducer。字段名保持 snake_case，因为它们是检查点数据。

## 离线检查

在仓库根目录：

```bash
npm run test:agent   # 本应用的测试
npm run check        # tsc、ESLint、Prettier 检查和全部测试
```

测试使用 LangChain 的 `fakeModel`、临时 SQLite 文件和本地番茄钟服务器，从不读取本应用的
`.env`、`mcp.json` 或 `data/`。测试不验证真实服务商的工具选择或措辞。
