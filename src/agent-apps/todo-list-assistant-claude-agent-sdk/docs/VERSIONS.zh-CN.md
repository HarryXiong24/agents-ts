# 版本学习指南

[English](VERSIONS.md) | 简体中文 · [用法](../README.zh-CN.md)

## 版本总览

本应用用 Claude Agent SDK 和 Groq 模型，重新实现 Python 应用
`src/agent_apps/todo_list_assistant_agent`（手工搭建的 LangGraph 待办助手）的全部功能，并按那个应用
的学习路线逐版推进。最后一列说明该版本中 Claude Code 已经自带了什么；其余部分都是应用代码。

| 版本       | 新增内容（与 Python 学习路线相同）         | 这里的学习重点                 | Claude Code 自带                                              |
| ---------- | ------------------------------------------ | ------------------------------ | ------------------------------------------------------------- |
| V1（当前） | 终端对话、时间/计算器工具、最小 ReAct 循环 | SDK 会话、进程内工具           | ReAct 循环、工具调度、会话内消息历史                          |
| V2         | 三字段待办、保存/更新/删除工具、文件持久化 | 工具契约与校验                 | 无：业务工具是应用代码                                        |
| V3         | SQLite 待办存储、提示词模板、模块边界      | 事务与模块划分                 | 无：存储是应用代码                                            |
| V4         | 持久对话、对话菜单、失败后续跑             | 用会话代替检查点               | 会话记录、`resume`、`listSessions`、`renameSession`           |
| V5         | 滚动摘要较早的轮次                         | 由运行时负责的压缩             | 自动上下文压缩（不能设置 500 token 这类自定义阈值）           |
| V6         | 工具执行历史与查询工具                     | 用 hook 观察工具               | `PostToolUse`／`PostToolUseFailure` hook 事件；记录是应用代码 |
| V7         | 工具观察与人工审批                         | 权限检查顺序与轮次内审批       | `canUseTool` 权限回调与 `PreToolUse` hook                     |
| V8         | 结构化待办草案与业务校验                   | 结构化输出与本地校验           | `outputFormat` JSON Schema 输出；业务校验是应用代码           |
| V9         | 每轮模型/工具限额、错误分类、SDK 重试      | CLI 负责的边界与应用负责的边界 | `maxTurns` 与请求重试；工具配额是应用代码里的 hook            |
| V10        | 本地 `mcp.json` 中的 MCP 服务器            | 把 MCP 连接交给 Claude Code    | Claude Code 本身就是 MCP 客户端（stdio 与 HTTP）              |
| V11        | 带渐进式披露的技能                         | 原生技能发现                   | 技能目录、按需加载与 `Skill` 工具                             |

每个版本只在用户要求时搭建。V1 之后的行描述计划中的对应关系，尚未实现；"自带"一列会在实际搭建
该版本时再次核实。

当前运行的代码是**第 1 版**。代码、提示词、工具描述和终端文案使用英文；输入 `exit` 或 `quit` 退出。

这里没有图节点。Claude Code 在子进程中运行 Agent 循环；应用只出现在启动该进程、提供工具、接入模型和
读取消息的地方。图中会标明哪些部分属于 Claude Code。

## 第 1 版：终端对话与最小 ReAct

### 学习目标

完整跟踪一次输入：用户输入、模型决策、工具执行、读取工具结果、最终回答，而这个循环由 Claude Code
运行。理解 Python 版中哪些组件在这里不用再写。接入模型的 Groq 桥接器属于基础设施，不在这个学习目标内；
见[附录](#附录groq-模型桥接器)。

### 组件图

```mermaid
flowchart TD
    A[终端输入] -->|一条用户消息| B[ClaudeSession]
    B --> C["Claude Code CLI 子进程（自带）：ReAct 循环 + 消息历史"]
    C -->|"POST /v1/messages（Anthropic 格式）"| D["Groq 桥接器（基础设施，见附录）"]
    D -->|Chat Completions| E[Groq 模型]
    E --> D --> C
    C -->|经 SDK 控制通道调用工具| F[进程内 MCP 服务器]
    F --> G[get_current_time / calculate]
    G -->|工具结果| C
    C -->|result 消息| H[打印回答]
    H -->|下一次输入，同一个进程| A
```

### 组成部分

| 组件             | 位置                                                    | 要理解什么                                                    |
| ---------------- | ------------------------------------------------------- | ------------------------------------------------------------- |
| 本地工具         | `agent/tools/time.ts`、`agent/tools/calculator.ts`      | `tool(名称, 描述, zod 结构, 处理函数)`；描述就是契约          |
| 工具服务器       | `agent/tools/index.ts` 中的 `createToolServer()`        | 进程内 MCP 服务器；工具名为 `mcp__todo__<工具>`               |
| Agent 循环       | Claude Code 自带                                        | 取代 Python 的模型节点、工具节点和 `route_after_model()`      |
| 会话选项         | `agent/runtime.ts` 中的 `buildOptions()`／`claudeEnv()` | 提示词、模型、工具、隔离，以及 Claude Code 把模型请求发到哪里 |
| 对话             | `agent/runtime.ts` 中的 `ClaudeSession`                 | 一次聊天一个进程；Claude Code 保存消息历史                    |
| 终端循环         | `console.ts` 中的 `chat()`                              | 只发送新输入，不重发历史                                      |
| 启动             | `main.ts` 中的 `main()`                                 | 配置、桥接器、会话、聊天，最后全部关闭                        |
| 模型接入（可选） | `agent/model/` 中的 `startModelBridge()`                | 当作返回 `url` 和 `token` 的黑盒；细节见附录                  |

### 从 Python 版到这里

| Python `todo_list_assistant_agent` 第 1 版                 | 这里                                                              |
| ---------------------------------------------------------- | ----------------------------------------------------------------- |
| `create_model()` 创建 `ChatGroq`                           | `startModelBridge()` 把 Groq 提供给 Claude Code（`agent/model/`） |
| `@tool` 函数、`bind_tools()`                               | `tool()` + `createSdkMcpServer()`；由 Claude Code 发送 schema     |
| `call_model()` 节点、`ToolNode`、`route_after_model()`     | 自带：Claude Code 的循环                                          |
| `chat()` 维护 `[*messages, HumanMessage(text)]`            | 自带：会话保存历史；`chat()` 只发一次输入                         |
| `.env` 中的 `GROQ_API_KEY`、`AGENT_MODEL`、`GROQ_BASE_URL` | 本应用 `.env` 中相同的键                                          |

### 阅读顺序

1. 读 `agent/tools/time.ts` 和 `agent/tools/calculator.ts`，看函数如何变成工具，再读 `createToolServer()`。
2. 读 `agent/runtime.ts` 中的 `claudeEnv()` 和 `buildOptions()`：哪些字段让 Claude Code 指向模型，
   哪些字段把你自己的 Claude Code 配置挡在外面。
3. 读 `ClaudeSession`：输入生成器、`runTurn()` 和 `close()`。
4. 读 `chat()` 和 `main()`，把启动步骤串起来。

第一遍阅读时跳过 `agent/model/`。把 `startModelBridge()` 当作黑盒：它返回 `url` 和 `token`，
`claudeEnv()` 把它们作为 `ANTHROPIC_BASE_URL` 和 `ANTHROPIC_API_KEY` 交给 Claude Code。细节见附录。

### 练习

- 向助手打招呼，观察没有 `Tool:` 行的回答。
- 询问当前时间，观察时间工具打印的那一行。
- 问七个 45 分钟的任务共多少小时，观察第一次计算的结果成为第二次计算的输入。
- 先说 "I only have 30 minutes a day"，再问一周有多少时间。
- 把 `.env` 中的 `AGENT_MODEL` 换成另一个 Groq 模型，再试一次。

### 自查

- Python 第 1 版中的哪些组件在这里由 Claude Code 自带？哪些仍然要你写？
- 为什么 `chat()` 只发送新输入？
- Groq key 放在哪里？Claude Code 拿到的是什么？
- `tools: []`、`settingSources: []` 和 `strictMcpConfig: true` 分别挡住了什么？

### 验证

```bash
npm run test:claude-agent-sdk                              # 离线测试
TODO_TEST_CLAUDE_RUNTIME=1 npm run test:claude-agent-sdk   # Claude Code CLI + 桥接器 + 模拟 Groq
```

- `tests/v1.test.ts`（8 个测试）：计算结果与错误、时间格式、工具名、配置、隔离选项、请求与响应
  转换、SSE 事件顺序、桥接器令牌检查、`count_tokens` 返回 404、Groq 错误透传，以及终端循环。
- `tests/runtime.test.ts`（需显式开启）：附带的 Claude Code CLI 2.1.332 经桥接器连接本机模拟的
  Groq。只有两个本地工具到达模型，系统提示词送达，工具结果以 `tool` 消息返回，第二次输入带着第一次
  的对话。
- 2026-12-03 用真实 Groq key 做了一次实测："How many hours are seven 45-minute tasks?" 调用了两次
  `calculate`（45×7，再 315÷60），1.6 秒内回答 5.25 小时，共 3 次 Groq 请求，没有后台请求。
- `npm run check` 通过。

## 学习路线状态

第 1 版已实现。第 2–11 版沿用 Python 应用的学习路线，在用户要求下一版时逐个加入。

## 记录后续版本

每新增一个版本，更新总览表中的对应行（包括 Claude Code 自带的部分），并追加一节，包含同样的部分：
学习目标、组件图、组成部分、与 Python 版的对应、阅读顺序、练习、自查和验证。中英文两版一起更新。

## 附录：Groq 模型桥接器

选读：这里说明 Groq 是怎么接进来的，任何版本都不依赖这些细节。它存在的原因只有一个：Claude Code
需要 Anthropic 端点，而 Groq 没有提供。

Claude Code 只调用 Anthropic Messages API（`POST /v1/messages`），而 Groq 提供的是 OpenAI 兼容的
Chat Completions API，没有 Anthropic 端点。`agent/model/` 启动一个本机 HTTP 服务器，把地址作为
`ANTHROPIC_BASE_URL` 交给 Claude Code：

- **请求：** `system` 数组中的文本块合成一条 system 消息；`tool_use` 块变成 `tool_calls`；
  `tool_result` 块变成 `tool` 消息；`tools` 变成函数定义。thinking 块会被丢弃。
- **响应：** Groq 的消息变成 `text` 与 `tool_use` 块并映射 `stop_reason`。Claude Code 请求的是流式
  响应，所以按完整的 SSE 序列（`message_start` … `message_stop`）返回；调用 Groq 本身不用流式。
- **错误：** Groq 的状态码、错误信息和 `Retry-After` 以 Anthropic 错误 JSON 的形式原样传回，由
  Claude Code 自己的重试逻辑处理（`CLAUDE_CODE_MAX_RETRIES=1`）。
- **密钥：** Groq key 只留在本进程里，Claude Code 拿到的是只对这个桥接器有效的随机令牌。
  `count_tokens` 返回 404，Claude Code 会自己估算上下文大小。

`agent/model/` 的阅读顺序：`index.ts`（唯一的导出）、`types.ts`（两边 API 的数据结构）、
`translate.ts`（`toChatCompletion()` 和 `toAnthropicMessage()`）、`sse.ts`（`toServerSentEvents()`），
最后是 `bridge.ts`（`startModelBridge()`）。

自查：调用 Groq 不用流式，为什么响应仍然以 SSE 流式返回？
