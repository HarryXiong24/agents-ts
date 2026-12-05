# 版本学习指南

[English](VERSIONS.md) | 简体中文 · [用法](../README.zh-CN.md)

## 版本总览

本应用用 Claude Agent SDK 和 Groq 模型，重新实现 Python 应用
`src/agent_apps/todo_list_assistant_agent`（手工搭建的 LangGraph 待办助手）的全部功能，并按那个应用
的学习路线逐版推进。最后一列说明该版本中 Claude Code 已经自带了什么；其余部分都是应用代码。

| 版本       | 新增内容（与 Python 学习路线相同）            | 这里的学习重点                 | Claude Code 自带                                                                |
| ---------- | --------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------- |
| V1         | 终端对话、时间/计算器工具、最小 ReAct 循环    | SDK 会话、进程内工具           | ReAct 循环、工具调度、会话内消息历史                                            |
| V2         | 三字段学习计划、保存/更新/删除工具、JSON 文件 | 不重建提示词也能给模型最新数据 | `UserPromptSubmit` hook 事件；存储和工具是应用代码                              |
| V3         | SQLite 学习计划存储（模块边界已具备）         | 表、事务与连接                 | 无：存储是应用代码                                                              |
| V4（当前） | 保存对话、对话菜单、失败后接着进行            | 用会话代替检查点               | 会话记录、`resume`、`sessionId`/`title`、`listSessions`；不会自动做完失败的一轮 |
| V5         | 滚动摘要较早的轮次                            | 由运行时负责的压缩             | 自动上下文压缩（不能设置 500 token 这类自定义阈值）                             |
| V6         | 工具执行历史与查询工具                        | 用 hook 观察工具               | `PostToolUse`／`PostToolUseFailure` hook 事件；记录是应用代码                   |
| V7         | 工具观察与人工审批                            | 权限检查顺序与轮次内审批       | `canUseTool` 权限回调与 `PreToolUse` hook                                       |
| V8         | 结构化待办草案与业务校验                      | 结构化输出与本地校验           | `outputFormat` JSON Schema 输出；业务校验是应用代码                             |
| V9         | 每轮模型/工具限额、错误分类、SDK 重试         | CLI 负责的边界与应用负责的边界 | `maxTurns` 与请求重试；工具配额是应用代码里的 hook                              |
| V10        | 本地 `mcp.json` 中的 MCP 服务器               | 把 MCP 连接交给 Claude Code    | Claude Code 本身就是 MCP 客户端（stdio 与 HTTP）                                |
| V11        | 带渐进式披露的技能                            | 原生技能发现                   | 技能目录、按需加载与 `Skill` 工具                                               |

每个版本只在用户要求时搭建。V4 之后的行描述计划中的对应关系，尚未实现；"自带"一列会在实际搭建
该版本时再次核实。

当前运行的代码是**第 4 版**。代码、提示词、工具描述和终端文案使用英文；输入 `exit` 或 `quit` 退出。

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
3. 读 `ClaudeSession`：输入队列（`utils/async-queue.ts` 中的 `AsyncQueue`）、`runTurn()` 和 `close()`。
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

## 第 2 版：在文件中保存和删除学习计划

### 学习目标

跟踪信息如何从对话写进文件、经过重启，再回到模型面前。Python 版在每次调用模型前都从文件重建系统
提示词。Claude Code 自己组装模型请求，系统提示词在整个会话里固定不变，所以这一版要学的是：应用还能在
哪两个地方把最新数据放到模型面前——每次输入到达时的 `UserPromptSubmit` hook，以及每次修改后的工具结果。

数据与 Python 第 2 版相同：学习计划列表，每条恰好三个字段 `project`、`minutes`、`date`，用
`save_study_plan` 保存，用 `delete_study_plan` 删除。Python 应用在第 5 版把计划改名为待办，本应用到
那一版再跟着改。

### 组件图

橙色是新增部分。Claude Code 的循环和 V1 的工具不变。

```mermaid
flowchart TD
    A[终端输入] -->|一条用户消息| B[ClaudeSession]
    B --> C["Claude Code CLI（自带）：ReAct 循环 + 消息历史"]
    C -->|"输入到达：UserPromptSubmit（自带的 hook 事件）"| K[新增：plansContextHook]
    P[新增：data/study_plans.json] -->|loadPlans| K
    T[新增：study-plans-prompt.md] --> K
    K -->|additionalContext：当前计划| C
    C -->|POST /v1/messages| D[Groq 桥接器] --> E[Groq 模型]
    C -->|调用工具| F[进程内 MCP 服务器]
    F --> G[get_current_time / calculate]
    F --> S[新增：save_study_plan]
    F --> X[新增：delete_study_plan]
    S -->|savePlan 新增或更新| P
    X -->|deletePlan 按项目和日期匹配| P
    S -->|结果 + 修改后的全部计划| C
    X -->|结果 + 修改后的全部计划| C
    C -->|result 消息| H[打印回答]
    H -->|下一次输入，同一个进程| A
    classDef added fill:#fff3df,stroke:#c76a00,stroke-width:2px;
    class K,P,T,S,X added;
```

### Claude Code 自带的与应用代码

| 部分                                     | 由谁提供                                                 |
| ---------------------------------------- | -------------------------------------------------------- |
| 调用新工具，并把结果交回模型             | 自带：与 V1 相同的循环                                   |
| 输入到达时调用回调，并加入它返回的上下文 | 自带：`UserPromptSubmit` hook 事件与 `additionalContext` |
| 计划文件、校验、保存、删除和列表文本     | 应用代码                                                 |
| 每次调用模型前把最新计划放到模型面前     | 做不到：系统提示词在整个会话里固定                       |

运行时测试中还观察到：Claude Code 会在第一次输入旁边加上自己的上下文，包括环境信息（工作目录、平台）
和今天的日期。

### 组成部分

| 组件       | 位置                                                         | 要理解什么                                                                 |
| ---------- | ------------------------------------------------------------ | -------------------------------------------------------------------------- |
| 计划存储   | `agent/memory.ts`                                            | `loadPlans()`、`savePlan()`、`deletePlan()`；校验；一步替换整个文件        |
| 计划工具   | `agent/tools/plans.ts` 中的 `createPlanTools()`              | 工具契约；输入错误和文件错误变成失败结果；结果里列出全部计划               |
| 工具服务器 | `agent/tools/index.ts` 中的 `createToolServer(plansFile)`    | 返回服务器和 `mcp__todo__…` 工具名，`allowedTools` 预先放行这些名字        |
| 计划上下文 | `agent/hooks.ts` 中的 `plansContextHook()`／`plansContext()` | 每次输入都重新读文件；文件损坏时给出说明，而不是让这一轮失败               |
| 提示词     | `prompt-templates/`、`agent/prompts.ts` 中的 `formatPlans()` | 系统提示词里的计划规则；`study-plans-prompt.md` 用 JSON 列表填入 `{plans}` |
| 配置       | `config/app.ts` 中的 `plansFile()`                           | `data/study_plans.json`，Git 会忽略                                        |
| 会话选项   | `agent/runtime.ts` 中的 `buildOptions()`                     | `hooks: { UserPromptSubmit: [...] }`                                       |

### 从 Python 版到这里

| Python `todo_list_assistant_agent` 第 2 版                         | 这里                                                                     |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| `call_model()` 每次调用前读取计划并重建系统提示词                  | hook 在输入到达时加入列表；保存／删除结果在同一轮后续调用中带上列表      |
| `study_plans_prompt.md` 的 `{plans}` 放在系统提示词里              | `study-plans-prompt.md` 的 `{plans}` 放在 hook 上下文和工具结果里        |
| `@tool` `save_study_plan`／`delete_study_plan`，分钟用 `StrictInt` | 同名、同契约的 `tool()`；分钟用 `z.number().int()`                       |
| `memory.py`：`load_plans()`、`save_plan()`、`delete_plan()`        | `agent/memory.ts`：`loadPlans()`、`savePlan()`、`deletePlan()`，规则相同 |
| 读-改-写外面加 `Lock`；`NamedTemporaryFile` 后替换                 | 不需要锁：每个操作都是同步的；临时文件改名覆盖原文件                     |
| 把工具加进 `TOOLS`，复用工具节点和边                               | 把工具加进 `createToolServer()`，复用 Claude Code 的循环                 |

一处有意的差异：Python 每次调用都替换系统提示词里的计划部分，模型只看到一份列表。这里每次输入都会往
对话里加一份新列表，旧列表留在历史中；提示词告诉模型以最新的列表为准。因此每次输入都要多花一份列表的
token。

### 阅读顺序

下面的 JSON 存储是历史实现：第 3 版把它换成 SQLite，并把 `plansFile()` 改名为 `plansDatabase()`。
阅读现在的 `agent/memory.ts` 时，请按第 3 版的阅读顺序。

1. `agent/memory.ts`：三个字段、校验、`loadPlans()`、`savePlan()`、`deletePlan()` 和 `writePlans()`。
2. `agent/tools/plans.ts`，再读 `agent/tools/index.ts` 中的 `createToolServer()`。
3. 两个 Markdown 模板，再读 `agent/prompts.ts` 中的 `formatPlans()`。
4. `agent/hooks.ts`，再看 `buildOptions()` 中的 `hooks` 那一行。
5. 按下面的流程跟踪保存、重启后读取和删除。

### 保存流程

```text
用户：Save a 60-minute Python plan for 2026-10-29.
    -> UserPromptSubmit hook 加入当前列表（例如 []）
    -> save_study_plan(project="Python", minutes=60, date="2026-10-29")
    -> savePlan() 校验、更新列表并替换文件
    -> 工具结果确认保存，并列出全部计划
    -> Claude Code 把结果交给模型，模型回答
```

### 重启后读取

```text
重启：新的 Claude Code 进程，对话为空
    -> 用户：What study plans do I have?
    -> hook 读取 data/study_plans.json，把列表加到这次输入旁边
    -> 模型根据列表回答，或用计算器算总时长
```

### 删除流程

```text
用户：Delete the Python plan for 2026-10-29.
    -> delete_study_plan(project="Python", date="2026-10-29")
    -> deletePlan() 校验键，只删除匹配的计划
    -> 结果确认删除或说明没有匹配，并列出全部计划
```

没有匹配的计划时返回"未找到"，不会创建或重写文件。删除最后一条计划会写入 `[]`。文件内容不是有效列表
时会报告错误并保持原样；写入失败时保留原来的文件。

### 练习

1. 在没有计划文件时启动，像以前一样聊天并使用 V1 的工具。
2. 保存 Python、60 分钟、2026-10-29，检查 `data/study_plans.json` 中恰好有三个字段。
3. 再加同一天的 English 和另一天的 Python，三条都保留。
4. 把第一条 Python 改为 1.5 小时，只有它的分钟数变化（90）。
5. 重启后询问所有已保存的计划。
6. 要求保存计划但不给时长或日期，助手应当追问。相对日期需要时间工具。
7. 删除第一条 Python 计划，再删一次，观察"未找到"。
8. 聊天进行中手工编辑 `data/study_plans.json` 后再问：hook 每次输入都会重新读文件。
9. 把文件内容改成 `oops` 再问：助手说明计划暂时不可用，文件保持原样。

工具选择取决于模型。通过 `Tool:` 行和文件内容确认写入。

### 自查

- 为什么本应用不能像 Python 版那样，在每次调用模型前把计划列表放进系统提示词？
- 下一次输入本来就会从 hook 拿到列表，为什么保存和删除的结果还要列出全部计划？
- 为什么 `agent/memory.ts` 不需要锁？
- 对话中的旧列表会怎样？提示词是如何处理的？
- 为什么新工具不需要改动 Claude Code 的循环？

### 验证

- `tests/v2.test.ts`（9 个测试）：从空开始、按项目和日期新增与更新、只删除匹配项、删除未命中时不创建
  文件、删完最后一条写入 `[]`、输入校验、损坏的文件保持不变、工具结果与 `Tool:` 行、错误输入返回失败
  结果、hook 的输出、每次输入重新读取文件，以及 hook 的注册。
- `tests/runtime.test.ts`（需显式开启，第二个测试）：真实的 Claude Code CLI 通过进程内工具保存计划，
  文件中有这条计划；第一次输入带着 hook 加入的空列表；工具结果带着列表到达模型；第二次输入带着重新
  读取的列表。
- 2026-12-03 用真实 Groq key 在临时数据目录中实测：四次输入依次保存 Python（60 分钟）、保存以 1.5 小时
  给出的 English（存为 90）、列出两条并算出总计 150 分钟、删除 Python；文件最后只剩 English。模型自己算了
  60 + 90，没有调用计算器。后两次输入分别用了 14 秒和 21 秒，原因没有调查。
- `npm run check` 通过（76 个测试；2 个运行时测试需显式开启）。

## 第 3 版：SQLite 存储

### 学习目标与范围

用 `better-sqlite3` 把 JSON 文件换成 SQLite 数据库。学习表、参数、事务和连接，同时保持四个工具、
三个计划字段、保存／更新／删除的行为，以及计划到达模型的方式（第 2 版的 hook 和工具结果）都不变。

改动集中在 `agent/memory.ts`：三个公开函数的名字和返回值保持不变。不需要数据库服务器或 ORM。文件是
`data/study_plans.sqlite`；旧的 `data/study_plans.json` 不再读取。

Python 第 3 版还把构图代码从 `main.py` 拆出来，并把 Markdown 目录改名为 `prompt_templates/`。这些边界
在这里从第 1 版就有了（`agent/runtime.ts`、`agent/prompt-templates/`），所以不需要移动文件。

### 组件图

橙色部分替换了存储实现。其他都不变：Claude Code 的循环、hook、工具和提示词与第 2 版相同。

```mermaid
flowchart TD
    A[终端输入] -->|一条用户消息| B[ClaudeSession]
    B --> C["Claude Code CLI（自带）：ReAct 循环 + 消息历史"]
    C -->|UserPromptSubmit| K[plansContextHook]
    K -->|loadPlans| R[替换：SELECT ... ORDER BY rowid]
    DB[(替换：data/study_plans.sqlite)] --> R
    K -->|additionalContext：当前计划| C
    C -->|调用工具| F[进程内 MCP 服务器]
    F --> S[save_study_plan]
    F --> X[delete_study_plan]
    S -->|savePlan| W[替换：INSERT ... ON CONFLICT DO UPDATE]
    X -->|deletePlan| D[替换：DELETE WHERE project = ? AND date = ?]
    W --> DB
    D --> DB
    S -->|结果 + 全部计划| C
    X -->|结果 + 全部计划| C
    C -->|POST /v1/messages| G[Groq 桥接器] --> M[Groq 模型]
    C -->|result 消息| H[打印回答]
    classDef changed fill:#fff3df,stroke:#c76a00,stroke-width:2px;
    class DB,R,W,D changed;
```

### Claude Code 自带的与应用代码

| 部分                    | 由谁提供                             |
| ----------------------- | ------------------------------------ |
| 计划表、SQL、事务和连接 | 应用代码                             |
| 任何形式的业务存储      | 没有：Claude Code 只保存它自己的文件 |
| 第 1、2 版的全部内容    | 不变                                 |

### 表：恰好三个业务字段

```sql
CREATE TABLE IF NOT EXISTS study_plans (
  project TEXT NOT NULL CHECK (length(trim(project)) > 0),
  minutes INTEGER NOT NULL
    CHECK (typeof(minutes) = 'integer' AND minutes BETWEEN 1 AND 1440),
  date TEXT NOT NULL,
  PRIMARY KEY (project, date)
);
```

复合主键保证同一项目同一天只有一条计划。`CHECK` 规则在 SQL 里重复了应用的校验，所以即使绕过
`agent/memory.ts` 直接写入，也存不进空项目或 1–1440 以外的时长。TypeScript 校验仍会去掉项目名两端
空白，检查分钟是整数、日期真实存在；保存和读取使用完整校验，删除只校验键。`better-sqlite3` 把整数值的
JavaScript 数字绑定为 SQL 整数，所以 `typeof(minutes) = 'integer'` 会接受 60、拒绝 1.5。

`ORDER BY rowid` 保持计划第一次保存的顺序，更新后也不变。`rowid` 是 SQLite 内部的行号，不是业务字段。

### 接口不变，操作换成 SQL

| 能力 | 函数                                         | SQL                                                | 结果                         |
| ---- | -------------------------------------------- | -------------------------------------------------- | ---------------------------- |
| 新增 | `savePlan(database, project, minutes, date)` | `INSERT`                                           | 保存后的三字段计划           |
| 更新 | 同一个 `savePlan(...)`                       | `ON CONFLICT(project, date) DO UPDATE SET minutes` | 其他计划保留                 |
| 读取 | `loadPlans(database)`                        | `SELECT project, minutes, date ORDER BY rowid`     | 完整列表                     |
| 删除 | `deletePlan(database, project, date)`        | `DELETE WHERE project = ? AND date = ?`            | `true`；没有匹配时为 `false` |

用户提供的值一律以 `?` 参数绑定，从不拼进 SQL 文本。

### 连接、事务与错误

- `withDatabase()` 为每个操作打开新连接，首次使用时建表，在 `db.transaction(...)` 中执行（正常返回
  就提交，出错就回滚），并在 `finally` 中关闭连接。工具调用之间、输入之间都不保留打开的连接。
- `timeout: 5000` 让连接在别的进程持有写锁时等待，而不是立刻失败。
- 第 2 版的临时文件替换去掉了。第 2 版不需要锁，是因为 JSON 操作在同一进程里都是同步的；SQLite 的事务
  还能处理其他进程同时写同一个文件的情况。
- 数据库无法打开、读取或写入时抛出 `PlanStorageError`。工具把它作为失败结果交给模型，hook 告诉模型
  计划暂时不可用，和以前 JSON 文件损坏时一样。
- 空数据库返回 `[]`；删除最后一条计划后留下空表。

### 从空数据库开始

第 3 版不导入旧数据。`CREATE TABLE IF NOT EXISTS` 在首次使用时准备一张空表；`data/study_plans.json`
即使有效也不会读取，也没有迁移函数或版本表。之后启动会复用这张表。

### 从 Python 版到这里

| Python `todo_list_assistant_agent` 第 3 版                          | 这里                                                               |
| ------------------------------------------------------------------- | ------------------------------------------------------------------ |
| 标准库 `sqlite3`，`data/study_plans.sqlite`                         | `better-sqlite3`（同步 API），`data/study_plans.sqlite`            |
| `_connect()`：`@contextmanager`、`with connection`、`closing()`     | `withDatabase()`：`db.transaction(...)`，在 `finally` 中 `close()` |
| 相同的表、`CHECK` 规则、复合主键、UPSERT 和 `ORDER BY rowid`        | 相同                                                               |
| 终端处理 `sqlite3.Error`                                            | `SqliteError` 转成 `PlanStorageError`，由工具和 hook 报告          |
| `graph.py` 从 `main.py` 拆出；`prompts/` 改名为 `prompt_templates/` | 第 1 版起就已分开，不需要移动                                      |

### 改动的文件

| 文件                                                                                            | 改动                                                                |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `agent/memory.ts`                                                                               | SQLite 表、`withDatabase()`、同样的三个公开函数                     |
| `config/app.ts`                                                                                 | `plansFile()`（JSON）改为 `plansDatabase()`（`study_plans.sqlite`） |
| `agent/tools/plans.ts`、`agent/hooks.ts`、`agent/tools/index.ts`、`agent/runtime.ts`、`main.ts` | 改为传入数据库路径，行为不变                                        |
| `tests/v2.test.ts`                                                                              | 同样的规则，改为针对 SQLite 检查                                    |
| `tests/v3.test.ts`                                                                              | 新增的 SQLite 检查（见下文）                                        |

### 阅读顺序

1. `agent/memory.ts` 中的 `CREATE_TABLE`：列、`CHECK` 规则、复合主键。
2. `withDatabase()`：每个操作一个连接、事务、`close()`。
3. `loadPlans()`（`SELECT`）、`savePlan()`（UPSERT）、`deletePlan()`（`DELETE` 与 `changes`）。
4. 确认 `agent/tools/plans.ts` 和 `agent/hooks.ts` 只改了传递路径的名字。

### 练习

1. 在没有数据库时启动，保存一条计划，再用 `sqlite3` 命令行打开 `data/study_plans.sqlite`：
   `.schema study_plans`，然后 `SELECT * FROM study_plans;`。
2. 用不同分钟数两次保存同一项目同一天，确认只有一行。
3. 聊天进行中用 `sqlite3` 工具插入一行，再询问计划：hook 每次输入都会查询数据库。
4. 在 `sqlite3` 工具中执行 `INSERT INTO study_plans VALUES ('Python', 0, '2026-10-29');`，阅读 `CHECK` 错误。
5. 保存名为 `Bob's "SQL"` 的项目，再把它删除。
6. 在 `data/study_plans.json` 中放一份 JSON 计划列表并重启：它会被忽略。

### 自查

- 复合主键保证了什么？JSON 版本需要在代码里检查的是哪一点？
- 为什么工具、hook 和提示词都不用改？
- 为什么要用参数绑定值？
- 聊天进行中，另一个进程保存的计划会怎样？
- 为什么每个操作都打开并关闭自己的连接？

### 验证

- `tests/v3.test.ts`（8 个测试）：表的三列和复合主键；直接写 SQL 时的 `CHECK` 与 `UNIQUE` 错误；包含
  引号和 SQL 文本的项目名按文本保存；跨连接保留数据且不留下 journal 文件；写入失败时回滚并保留已有计划；
  不是数据库的文件会报告错误、作为失败的工具结果返回且保持原样；两个子进程同时通过 `agent/memory.ts` 各保存
  20 条计划，41 条全部存在；`data/study_plans.json` 无论是否有效都被忽略。
- `tests/v2.test.ts`（9 个测试）改为针对 SQLite 检查保存、更新、删除、校验、工具和 hook。
- `tests/runtime.test.ts`（需显式开启）：真实的 Claude Code CLI 把计划存进数据库，下一次输入带着它。
- 2026-12-04 用真实 Groq key 在临时数据目录中实测，输入与第 2 版相同的四句：数据库最后只剩 English
  （90 分钟）。第三、四次输入又分别用了 12 秒和 29 秒，原因没有调查。
- `npm run check` 通过（83 个测试；2 个运行时测试需显式开启）。

## 第 4 版：保存对话并继续

### 学习目标与范围

对话在重启后仍在，启动时从菜单里选一个，并能在失败的一轮之后接着进行。四个工具、三个计划字段、计划数据库
以及计划到达模型的方式都保持不变。

Python 第 4 版用 LangGraph 实现：`MessagesState` 合并消息，`SqliteSaver` 把检查点写进
`data/checkpoints.sqlite`，`thread_id` 选定对话。Claude Code 不需要这些。从第 1 版起它就自己保存消息
历史；现在只是让它把历史**存成**会话记录文件，之后的进程按会话 ID **恢复**（resume）。应用只补上菜单、
命名规则，以及"上一轮没有完成"的提示。

### 组件图

橙色是新增或改动的部分。会话记录是 Claude Code 自己的文件，不是应用的数据库。

```mermaid
flowchart TD
    ENTRY[main.ts：先取路径，选完对话再读模型配置] --> L[conversations.ts：listConversations]
    TR[("新增：Claude Code 会话记录<br/>data/claude_home/projects/&lt;workspace&gt;/&lt;id&gt;.jsonl")] -->|listSessions| L
    L -->|"普通列表 {id, title}"| MENU[console.ts：selectConversation]
    MENU -->|"已保存：{resume: id}<br/>新建：{sessionId, title}"| OPT[runtime.ts：buildOptions + sessionOptions]
    TR -->|getSessionMessages| FIN[conversations.ts：lastTurnFinished]
    FIN -->|未完成提示| CHAT[console.ts：chat]
    OPT --> B[ClaudeSession]
    CHAT -->|一条新输入| B
    B --> C["Claude Code CLI（自带）：ReAct 循环 + 消息历史"]
    C <-->|"新增（自带）：恢复时读取，每条消息都追加"| TR
    C -->|UserPromptSubmit| K[plansContextHook]
    C -->|调用工具| F[进程内 MCP 服务器：4 个工具]
    F --> P[(data/study_plans.sqlite：所有对话共用)]
    K --> P
    C -->|POST /v1/messages| G[Groq 桥接器] --> M[Groq 模型]
    classDef changed fill:#fff3df,stroke:#c76a00,stroke-width:2px;
    class ENTRY,L,TR,MENU,OPT,FIN,CHAT changed;
```

### Claude Code 自带的与应用代码

| 部分                               | 由谁提供                                                           |
| ---------------------------------- | ------------------------------------------------------------------ |
| 一轮进行中把每条消息写进会话记录   | Claude Code（`persistSession: true`，位于 `CLAUDE_CONFIG_DIR` 下） |
| 在新进程中载入已保存的对话         | Claude Code（`resume: <会话 ID>`）                                 |
| 给新会话命名并指定 ID              | Claude Code 选项 `title` 和 `sessionId`；名字由用户输入            |
| 不调用模型就列出会话、读取消息     | SDK 函数 `listSessions()` 和 `getSessionMessages()`                |
| 菜单、命名规则、"上一轮未完成"检查 | 应用代码（`console.ts`、`agent/conversations.ts`）                 |
| 自动把未完成的一轮做完             | 没有：由下一次用户输入接着进行（见下文）                           |

### 相对第 3 版的变化

| 文件                                        | 改动                                                                                                                         |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `agent/conversations.ts`                    | 新增：`listConversations()`、`newConversation()`、`sessionOptions()`、`endsWithAnswer()`、`lastTurnFinished()`               |
| `console.ts`                                | 新增 `selectConversation()`；`chat()` 显示对话名并提示未完成的一轮                                                           |
| `agent/runtime.ts`                          | `buildOptions()` 接收所选对话；`persistSession: false` 换成 `sessionOptions(...)`；模型请求失败时报告 Claude Code 的错误文本 |
| `config/app.ts`                             | `loadPaths()` 与 `DataPaths`（不需要 key）；`prepareDirectories()` 同时设置本进程的 `CLAUDE_CONFIG_DIR`                      |
| `main.ts`                                   | 先显示菜单，再读模型配置、启动桥接器和会话                                                                                   |
| `agent/prompt-templates/system-prompt.md`   | 对话历史按对话分别保存；计划共用                                                                                             |
| `agent/runtime-per-turn.ts`                 | 参考类在第一次输入之后改用 resume，不再重复传 `sessionId`                                                                    |
| `tests/v4.test.ts`、`tests/runtime.test.ts` | 新增检查（见"验证"）                                                                                                         |

### 沿代码走一遍启动

1. `main.ts` 只调用 `loadPaths()` 和 `prepareDirectories()`，后者同时设置 `process.env.CLAUDE_CONFIG_DIR`。
   SDK 的会话函数在本进程内运行并读取这个变量；CLI 子进程则通过 `options.env` 拿到同一路径。
2. `listConversations(workspace)` 调用 `listSessions({ dir, includeWorktrees: false })`。会话记录按 CLI 的
   工作目录（`data/workspace`）分组，所以只会出现本应用的会话。每个会话变成 `{ id, title }`，最近使用的在前。
   不创建模型，也不读取 key。
3. `selectConversation()` 打印列表。输入编号选择已保存的对话；输入 `0` 再输入新名字（去掉两端空白、区分大小写、
   不能为空、不能和列表中的重复）；`exit`/`quit` 退出。菜单编号只是位置，不是 ID。
4. 这时 `loadConfig()` 才读取 Groq key。选的是已保存的对话时，`lastTurnFinished()` 读取它的消息。
5. `buildOptions(..., selection)` 加上 `sessionOptions(selection)`：
   - 新建：`{ persistSession: true, sessionId: <uuid>, title: <名字> }`；
   - 已保存：`{ persistSession: true, resume: <id> }`（`resume` 不能和 `sessionId` 同时使用）。
6. Claude Code 创建或载入会话记录，一轮进行中把每条消息追加进去。终端仍然只发送新输入。
7. `session.close()` 结束输入流并等待 CLI 退出，让它写完文件。

会话 ID 是 UUID，名字是它的 title；Python 的 `thread_id` 就是名字本身。Claude Code 在第一次输入时才创建
会话记录，所以起了名字却没有输入就退出的对话，下次不会出现在列表里。

### 两个存储，两种用途

| 文件                                               | 内容                                                        | 归属与范围                    |
| -------------------------------------------------- | ----------------------------------------------------------- | ----------------------------- |
| `data/claude_home/projects/<workspace>/<id>.jsonl` | 每条消息：输入、hook 上下文、工具调用与结果、回答、错误提示 | Claude Code；每个对话一个文件 |
| `data/study_plans.sqlite`                          | `project`、`minutes`、`date`                                | 应用；所有对话共用            |

另一个对话能看到已保存的计划（hook 每次输入都会读取），但看不到这个对话的消息。两者都在 Git 忽略的 `data/` 下。

### 失败或中断的一轮

会话记录是一条消息一条消息写入的，不是按步骤边界。工具执行之后模型请求失败时，记录里已经有用户输入、工具请求
和工具结果，后面跟着 Claude Code 自己的错误消息（`model: "<synthetic>"`）。result 消息报告
`subtype: "success"` 加 `is_error: true`，文本就是错误；`runTurn()` 把它变成 `TurnFailed("API Error: ...")`。
终端打印错误并结束聊天，和 Python 第 4 版一样。

下次启动时菜单仍然列出这个对话，`lastTurnFinished()` 发现最后一条保存的消息不是最终回答
（`stop_reason: "end_turn"`），于是聊天开始时提示上一轮没有完成。**Claude Code 不会自己把这一轮做完**：
没有 `graph.invoke(None, config)` 的对应物，因为会话记录是消息列表，而不是待执行的图步骤。由下一次用户输入
接着进行：Claude Code 会把保存的工具结果再次发给模型，并去掉它自己的错误消息。工具不会再执行一次，失败前保存的
计划仍然保留。

和 Python 一样，计划写入与会话记录相互独立：之后的模型失败不会回滚已经写入的计划；工具在结果保存之前被中断，
如果模型再次请求，它可能会再执行一次。同一个对话一次只在一个进程中使用。

### 从 Python 版到这里

| Python `todo_list_assistant_agent` 第 4 版                       | 这里                                                                  |
| ---------------------------------------------------------------- | --------------------------------------------------------------------- |
| `MessagesState` 把新消息合并进保存的状态                         | Claude Code 自己保存历史（第 1 版起）                                 |
| `SqliteSaver` + `data/checkpoints.sqlite`                        | `data/claude_home` 下 Claude Code 的 JSONL 会话记录                   |
| `thread_id` = 对话名                                             | 会话 ID（UUID）+ `title`                                              |
| `checkpoints.list_threads()` 用 SQL 读取不同的 ID                | `listConversations()` 调用 `listSessions()`                           |
| `console.py` 中的 `select_thread(threads)`                       | `console.ts` 中的 `selectConversation(conversations)`，规则与文案相同 |
| saver 的生命周期：`with SqliteSaver.from_conn_string(...)`       | 没有连接：`close()` 让 CLI 写完文件                                   |
| `get_state(config).next` 和 `invoke(None, ...)` 续跑待执行的步骤 | `lastTurnFinished()` 只负责提示；由下一次输入接着进行                 |
| 名字排序；菜单不需要 key                                         | 最近使用的在前；菜单不需要 key                                        |

### 阅读顺序

1. `agent/conversations.ts`：先读模块注释，再读 `listConversations()` 和 `sessionOptions()`。
2. `console.ts` 中的 `selectConversation()`。
3. `main.ts` 中的 `run()`：路径、菜单，然后是模型配置和会话。
4. `agent/runtime.ts` 中的 `buildOptions()`：`...sessionOptions(conversation)`。
5. `endsWithAnswer()` 和 `lastTurnFinished()`；再看 `resultText()` 对 `is_error` 的处理。
6. `tests/runtime.test.ts` 末尾的两个新测试。

### 练习

1. 启动，选 `0`，命名 `study-python`，说"I want to learn decorators"，退出。再次启动，按编号选它，问自己想学什么。
2. 新建 `study-english`，确认它不知道 decorators，但能看到在 `study-python` 中保存的计划。
3. 在菜单中试试空名字、重复名字、`01` 和 `exit`。
4. 从 `.env` 删掉 `GROQ_API_KEY`：菜单照样打开，`exit` 也能退出；只有选定对话后才报告缺少 key。
5. 在 `data/claude_home/projects/` 下找到会话记录，读几行。

### 自查

- 哪个选项让 Claude Code 写会话记录，哪个选项载入会话记录？
- 为什么 `CLAUDE_CONFIG_DIR` 既要放进 `options.env`，又要设置在本进程里？
- 为什么 `resume` 不和 `sessionId` 一起用？
- 恢复之后，为什么终端仍然只发送新输入？
- 对于未完成的一轮，Claude Code 怎么做？LangGraph 又怎么做？

### 验证

- `tests/v4.test.ts`（10 个测试）：
  - 菜单：按编号选择；新名字去掉两端空白、区分大小写，拒绝空名字和重复名字；只接受普通的列表编号；
    在菜单和命名提示处都能 `exit`；
  - 新建与已保存对话的会话选项，以及它们出现在 `buildOptions()` 里；
  - `endsWithAnswer()` 对回答、输入、工具请求、工具结果和 Claude Code 错误消息的判断；
  - 菜单数据不需要 key：`loadConfig()` 失败时 `loadPaths()` 仍可用，`prepareDirectories()` 设置
    `CLAUDE_CONFIG_DIR`，空目录列出零个对话；
  - 聊天显示对话名、提示未完成的一轮，并在失败后结束聊天、说明如何继续。
- `tests/runtime.test.ts`（需显式开启，真实 Claude Code CLI 加模拟 Groq），新增两个测试：
  - 两个进程各建一个对话，列表最近使用的在前且没有模型请求；第三个进程恢复其中一个，只带它自己的历史；
  - 保存之后模型失败：`TurnFailed("API Error: 400 ...")`，计划已保存，这一轮报告为未完成；恢复后工具结果
    再次发给模型，保存只执行了一次，这一轮变为已完成。
- 2026-12-04 用真实 Groq key 在临时数据目录中实测，共三个进程：`study-python` 保存了 45 分钟的 Python 计划并
  提到 decorators；新建的 `study-english` 能看到计划，但不知道 decorators；恢复后的 `study-python` 两者都答出来了。
- `npm run check` 通过（93 个测试；4 个运行时测试需显式开启）。

## 学习路线状态

第 1–4 版已实现。第 5–11 版沿用 Python 应用的学习路线，在用户要求下一版时逐个加入。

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
