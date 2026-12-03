# 待办助手 Create Agent（TypeScript）

[English](README.md) | 简体中文

使用 LangChain `createAgent` 和应用中间件构建的终端待办助手。功能与 `../todo-list-assistant-agent`
中手工搭建的 LangGraph 应用相同，但 ReAct 循环由 `createAgent` 负责。每条待办恰好有三个字段：
`project`（名称）、`minutes`（预计时长）和 `date`（计划日期）。

本应用是 `agents` 仓库中 Python 应用 `src/agent_apps/todo_list_assistant_create_agent` 的
TypeScript 移植版。工具名、工具契约、提示词、State 字段、审批顺序和限额与 Python 版一致。
[docs/COMPARISON.zh-CN.md](docs/COMPARISON.zh-CN.md) 说明它与手工图版本的区别，以及
LangChain JS 与 LangChain Python 行为不同的地方。

| 工具                             | 用途                                       |
| -------------------------------- | ------------------------------------------ |
| `get_current_time`               | 读取本机本地日期和时间                     |
| `calculate`                      | 加、减、乘、除两个数                       |
| `save_todo`                      | 新增待办，或更新同名同日期待办的预计时长   |
| `delete_todo`                    | 经人工审批后删除匹配的待办                 |
| `list_todos`                     | 查询已保存的待办，可按名称/日期精确筛选    |
| `get_tool_history`               | 读取当前对话保留的最近工具执行记录         |
| `generate_todo_draft`            | 生成、校验并展示未保存的安排，然后结束本轮 |
| `load_skill` / `read_skill_file` | 加载随附的操作手册并读取参考文件           |
| `<server>_<tool>`                | 调用配置的 MCP 服务器，默认需要审批        |

## 运行

要求 Node.js 22 或更高版本。在仓库根目录安装一次依赖：

```bash
npm install
```

在本目录把 [`.env.example`](.env.example) 复制为 `.env` 并填写 key：

```dotenv
GROQ_API_KEY=your-api-key
AGENT_MODEL=openai/gpt-oss-20b
GROQ_BASE_URL=https://api.groq.com
```

在仓库根目录启动：

```bash
npm run todo-create-agent
```

对话菜单、退出命令、Ctrl+C/Ctrl+D 行为以及未完成轮次的续跑，都与手工图应用相同。本应用有
自己的启动命令、`.env`、`mcp.json`、技能和 `data/` 目录（`data/todos.sqlite`、
`data/todo_checkpoints.sqlite`），两个应用不会共享对话或待办，也可以同时运行。

## Agent 如何组装

`agent/agent.ts` 调用 `createAgent`，传入工具、系统提示词、完整的 `AgentState` schema、
checkpointer 和下面的中间件列表：

| 中间件                        | 钩子                          | 职责                                               |
| ----------------------------- | ----------------------------- | -------------------------------------------------- |
| `humanInTheLoopMiddleware`    | `afterModel`                  | 让 `delete_todo` 和 MCP 工具暂停等待审批（内置）   |
| `turnControlMiddleware`       | `wrapModelCall`、`afterModel` | 模型调用上限、工具预算、每次模型回复只允许一个工具 |
| `historyMiddleware`           | `beforeModel`、`afterAgent`   | 把当前轮的 ToolMessage 收集进 `tool_history`       |
| `summarizationMiddleware`     | `beforeModel`                 | 摘要较早的消息，保留最后 6 条（内置）              |
| `contextMiddleware`           | `wrapModelCall`               | 在系统提示词中放入最新的已存待办和最新草案         |
| `skillsMiddleware`            | `wrapModelCall`               | 技能目录与已激活技能的指令                         |
| `toolExecutionMiddleware`     | `wrapToolCall`                | 打印每次调用；把已知输入错误变成错误 ToolMessage   |
| `draftPresentationMiddleware` | `afterAgent`                  | 只展示一次 return-direct 草案的回复                |

钩子顺序：`before*` 按列表顺序运行，`after*` 按相反顺序运行，`wrap*` 按列表嵌套、第一个在
最外层。因此 `turnControlMiddleware` 会在审批中间件暂停之前检查批次，它的模型调用检查也包住
每一次模型请求。

## 行为

- **每次模型回复只允许一个工具。** 包含多个工具调用的回复会被整体拒绝（每个调用都得到错误
  结果），然后再次询问模型。会超出工具预算的批次会被拒绝并结束本轮。
- **预算。** 每个用户轮次最多 6 次模型调用、8 个工具请求。请求在审批前就占用预算，所以被
  拒绝的请求也计数。达到模型调用上限时，用固定回复结束本轮，不再请求服务商。
- **审批。** 终端显示每个待审批动作，用 `{ decisions: [{ type: "approve" }] }` 或带消息的
  `reject` 决定回应内置 HITL 中断。被拒绝的调用变成错误 ToolMessage，并记录在历史中。
- **草案。** `generate_todo_draft` 校验参数，让模型返回一个 JSON 对象并校验，把合格提案存入
  `todo_draft`，然后返回 `Command`。作为 return-direct 工具它会结束循环，由
  `draftPresentationMiddleware` 展示准备好的回复。不会写入待办数据库。
- **摘要。** 历史超过约 500 token 时，内置摘要器把较早的消息替换为一条摘要消息，保留最后
  6 条。发生时终端会打印提示。
- **历史。** 记录包含 `tool_name`、`tool_args`、`result` 和 `timestamp`；每个对话保留最近
  10 条，查询历史本身不被记录。
- **技能与 MCP。** 技能、`mcp.json` 字段和 MCP 错误处理与手工图应用相同，见它的 README。

## 项目结构

```text
todo-list-assistant-create-agent/
  main.ts            启动与资源生命周期
  console.ts         菜单、聊天循环、HITL 决定、错误提示
  terminal.ts        readline 输入
  config/            .env、Agent 设置、模型设置、mcp.json 解析
  agent/
    agent.ts         createAgent 调用与中间件顺序
    state.ts         AgentState 与各中间件的 state schema
    middleware/      每个中间件职责一个模块
    tools/           本地工具、草案工具与 createTools()
    memory.ts        TodoStore（SQLite）
    checkpoints.ts   检查点文件与对话列表
    mcp.ts           MCP 会话、包装与审批名单
    skills.ts        技能加载
    prompts.ts       提示词模板与构建函数
  mcp-servers/       示例 stdio MCP 服务器
  skills/            随附技能
  tests/             离线测试
```

## 离线检查

```bash
npm run test:create-agent   # 本应用的测试
npm run check               # tsc、ESLint、Prettier 检查和全部测试
```

测试使用 LangChain 的 `fakeModel`、临时 SQLite 文件和本地番茄钟服务器，从不读取本应用的
`.env`、`mcp.json` 或 `data/`，也不验证真实服务商的工具选择或措辞。
