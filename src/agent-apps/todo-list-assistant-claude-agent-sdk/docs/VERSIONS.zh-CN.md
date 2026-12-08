# 版本学习指南

[English](VERSIONS.md) | 简体中文 · [用法](../README.zh-CN.md)

## 版本总览

本应用用 Claude Agent SDK 和 Groq 模型，重新实现 Python 应用
`src/agent_apps/todo_list_assistant_agent`（手工搭建的 LangGraph 待办助手）的全部功能，并按那个应用
的学习路线逐版推进。最后一列说明该版本中 Claude Code 已经自带了什么；其余部分都是应用代码。

| 版本        | 新增内容（与 Python 学习路线相同）             | 这里的学习重点                 | Claude Code 自带                                                                                                                           |
| ----------- | ---------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| V1          | 终端对话、时间/计算器工具、最小 ReAct 循环     | SDK 会话、进程内工具           | ReAct 循环、工具调度、会话内消息历史                                                                                                       |
| V2          | 三字段学习计划、保存/更新/删除工具、JSON 文件  | 不重建提示词也能给模型最新数据 | `UserPromptSubmit` hook 事件；存储和工具是应用代码                                                                                         |
| V3          | SQLite 学习计划存储（模块边界已具备）          | 表、事务与连接                 | 无：存储是应用代码                                                                                                                         |
| V4          | 保存对话、对话菜单、失败后接着进行             | 用会话代替检查点               | 会话记录、`resume`、`sessionId`/`title`、`listSessions`；不会自动做完失败的一轮                                                            |
| V5          | 滚动摘要较早的轮次；学习计划改为待办，全新存储 | 由应用触发的压缩               | 压缩：`/compact`、摘要请求、改写历史、`compact_boundary`、从摘要恢复；500 token 阈值是应用代码                                             |
| V6          | 工具执行历史与查询工具                         | 用 hook 观察工具               | `PostToolUse`／`PostToolUseFailure` hook 事件，带结果或错误；记录及其存储是应用代码                                                        |
| V7          | 工具观察与人工审批                             | 权限检查顺序与轮次内审批       | `canUseTool` 权限回调，Claude Code 对未决定的调用会调用并等待它；提示、观察者和拒绝记录是应用代码                                          |
| V8          | 结构化待办草案与业务校验                       | 结构化输出与本地校验           | 单独查询上的 `outputFormat` JSON Schema 输出，由 Claude Code 检查；工具结果上的 `claude/endTurn`；业务检查、草案存储和批次规则是应用代码   |
| V9          | 每轮模型/工具限额、错误分类、SDK 重试          | CLI 负责的边界与应用负责的边界 | `maxTurns`（模型请求上限，结果为 `error_max_turns`）和带失败状态的请求重试；工具调用额度、错误类别和终端建议是应用代码                     |
| V10         | 本地 `mcp.json` 中的 MCP 服务器                | 把 MCP 连接交给 Claude Code    | Claude Code 本身就是 MCP 客户端（stdio 与 HTTP）：启动服务器、列出并调用工具；`mcp.json`、启动检查、白名单、审批和工具额度是应用代码       |
| V11（当前） | 带渐进式披露的技能                             | 原生技能发现                   | Claude Code 列出技能，用 `Skill` 工具从本地插件加载，并在摘要后保留；检查 `skills/`、插件、`read_skill_file`、活动技能和整批规则是应用代码 |

每个版本都在用户要求时才搭建。每一行都已实现，"自带"一列在搭建该版本时核实过。

当前运行的代码是**第 11 版**。代码、提示词、工具描述和终端文案使用英文；输入 `exit` 或 `quit` 退出。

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

## 第 5 版：滚动摘要与待办命名

### 学习目标与范围

让长对话保持简短。自上次摘要以来的对话足够长时，在下一条输入发给模型之前，把较早的轮次换成一段简短摘要。
同一版本还把学习计划改名为**待办**（todo），并从全新的存储开始，与 Python 第 5 版一致。

Python 第 5 版新增 `summarize` 图节点，有自己的模型调用、自己的摘要提示词和 `RemoveMessage` 更新。这里
Claude Code 本来就会摘要对话：这就是**压缩**（compaction），也是它 `/compact` 命令背后的机制。它负责写摘要、
在内存历史和保存的会话记录里替换较早的消息，恢复的对话也从摘要开始。应用只保留两件事：**何时**摘要，以及
摘要时**保留什么**的附加规则。

范围分两部分：

- **待办命名与全新存储。** 学习计划变成待办：工具 `save_todo` 和 `delete_todo`，数据库 `data/todos.sqlite`
  中的 `todos` 表，"Current todo list" 段落，以及系统提示词里的待办措辞。对话移到新的 Claude Code 目录
  `data/todo_claude_home`（对应 Python 的 `data/todo_checkpoints.sqlite`）。`data/study_plans.sqlite`、
  `data/study_plans.json` 和 `data/claude_home` 被忽略，不做迁移。三个字段不变：`project` 是待办名称，
  `minutes` 是预计时长，`date` 是计划日期。仍然没有完成状态字段，"做完了"也绝不等于删除。
- **滚动摘要。** 本应用 `.env` 中的 `SUMMARY_TRIGGER_TOKENS`（默认 500）。

### 组件图

橙色是新增或改动的部分。

```mermaid
flowchart TD
    IN[console.ts：chat 读入一条输入] --> SUM[summaries.ts：Summarizer.summarizeIfDue]
    TR[("Claude Code 会话记录<br/>data/todo_claude_home/...jsonl")] -->|getSessionMessages：上次摘要之后的消息| SUM
    SUM -->|"估算 ≥ SUMMARY_TRIGGER_TOKENS<br/>且已完成轮次 ≥ 3"| CMP["ClaudeSession.compact()<br/>/compact + summary-prompt.md"]
    CMP --> C["Claude Code CLI（自带）：压缩<br/>摘要请求、改写历史、compact_boundary"]
    C <-->|摘要替换较早的消息| TR
    SUM -->|不需要摘要| RUN[ClaudeSession.runTurn]
    CMP --> RUN
    RUN --> C
    C -->|UserPromptSubmit| K[todosContextHook：Current todo list]
    C -->|工具调用| F["进程内 MCP 服务器：<br/>时间、计算器、save_todo、delete_todo"]
    F --> P[(data/todos.sqlite)]
    K --> P
    C -->|POST /v1/messages| G[Groq 桥接器] --> M[Groq 模型]
    RUN -->|回答；若做了摘要再打印 Context 提示| OUT[终端]
    classDef changed fill:#fff3df,stroke:#c76a00,stroke-width:2px;
    class IN,SUM,CMP,TR,K,F,P,OUT changed;
```

### Claude Code 自带的与应用代码

| 部分                                                   | 由谁提供                                                                   |
| ------------------------------------------------------ | -------------------------------------------------------------------------- |
| 请模型为对话写摘要                                     | Claude Code（`/compact`，使用它自己的摘要提示词）                          |
| 在内存和磁盘上用摘要替换较早的消息                     | Claude Code（会话记录中的 `compact_boundary`）                             |
| 从摘要恢复已摘要的对话                                 | Claude Code（`resume` 只读取边界之后的消息）                               |
| 报告摘要：`status` 与 `compact_boundary` 两种 SDK 消息 | Claude Code（`compact_result`、`pre_tokens`、`post_tokens`）               |
| 摘要前后的 hook 事件                                   | Claude Code（`PreCompact`、`PostCompact`；这里没有使用）                   |
| 接近上下文窗口时自动摘要                               | Claude Code（自动压缩；窗口不能设到 100,000 token 以下）                   |
| 500 token 阈值、估算方法和三轮规则                     | 应用代码（`config/summary.ts`、`agent/summaries.ts`）                      |
| 附加的摘要规则                                         | 应用代码（`agent/prompt-templates/summary-prompt.md`，随 `/compact` 发送） |
| 待办命名、全新存储、终端提示                           | 应用代码                                                                   |

只靠 Claude Code 的自动压缩做不到 Python 的行为：它只在接近模型上下文窗口时才启动，而 `autoCompactWindow`
最小是 100,000 token。所以应用在每条输入之前检查自己的阈值，并自己发送 `/compact`。

### 相对第 4 版的变化

| 文件                                                    | 变化                                                                                                        |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `agent/memory.ts`                                       | `TodoItem`、`loadTodos()`、`saveTodo()`、`deleteTodo()`、`TodoInputError`、`TodoStorageError`；表 `todos`   |
| `agent/tools/todos.ts`（原 `plans.ts`）                 | `save_todo`、`delete_todo`，结果如 `Saved todo: ..., estimated 30 minutes, scheduled for ...`               |
| `agent/prompt-templates/todo-list-prompt.md`（改名）    | "# Current todo list"；列表优先于之前的消息和摘要                                                           |
| `agent/prompt-templates/system-prompt.md`               | 待办措辞、没有完成状态字段、摘要只是历史而不是事实来源                                                      |
| `agent/prompt-templates/summary-prompt.md`              | 新增：附加到 Claude Code 摘要提示词上的规则                                                                 |
| `agent/hooks.ts`、`agent/prompts.ts`                    | `todosContext()`、`todosContextHook()`、`formatTodos()`、`SUMMARY_PROMPT`                                   |
| `agent/summaries.ts`                                    | 新增：`estimateTokens()`、`savedTexts()`、`finishedTurns()`、`summaryDue()`、`Summarizer`                   |
| `agent/runtime.ts`                                      | 新增 `ClaudeSession.compact()`；`runTurn()` 与 `compact()` 共用一个读取循环                                 |
| `config/summary.ts`、`config/app.ts`、`.env.example`    | `SUMMARY_TRIGGER_TOKENS`；`todosDatabase()` = `data/todos.sqlite`；`claudeHome()` = `data/todo_claude_home` |
| `console.ts`、`main.ts`                                 | 需要时在输入之前摘要；回答后打印 `Context: Earlier conversation summarized; the latest exchange kept.`      |
| `tests/v5.test.ts`、`tests/runtime.test.ts`、之前的测试 | 新增检查；之前的测试改用待办名称                                                                            |

### 什么时候做摘要

每条输入之前，`Summarizer.summarizeIfDue(session, input)` 会：

1. 用 `getSessionMessages(id, { dir })` 读取保存的消息。做过摘要后它只返回边界之后的消息，第一条就是摘要本身，
   所以摘要会计入下一次估算，与 Python 一致；
2. 去掉 Claude Code 对 `/compact` 命令的记录（`<command-name>`、`<local-command-stdout>`），它们只是记账；
3. 按 LangChain `count_tokens_approximately` 的方式估算：字符数 ÷ 4，每条消息再加 3，范围包括用户文本、回答、
   工具调用、工具结果和新输入。系统指令、待办列表和工具 schema 不计入；
4. 估算值**不少于** `SUMMARY_TRIGGER_TOKENS`，并且已完成轮次（`stop_reason: "end_turn"` 的回答）**至少三轮**时
   才摘要，也就是除了最近两轮外至少还有一轮更早的。短对话无论单条消息多长都不会被摘要。

`SUMMARY_TRIGGER_TOKENS` 必须是正整数；显式写了无效值会让启动失败。只读取本应用的 `.env`。

### 摘要是怎样生成的

`ClaudeSession.compact(instructions)` 把 `/compact <summary-prompt.md>` 推进与普通输入相同的输入流。Claude Code
认出这是命令，不会把它当作问题发给模型。接着它：

1. 向模型发一次请求：整个对话加上它自己的摘要提示词，要求先写 `<analysis>` 再写 `<summary>`。我们的规则作为
   "Additional Instructions" 附在后面：这是待办对话而不是代码、约 100–150 token、以最近的更正为准、只有工具
   结果支持时才提待办操作、当前待办以数据库为准、不编造事实；
2. 只保留 `<summary>` 块，并重建历史：摘要消息、摘要前的**最近一条回答**，以及一条命令记录；
3. 在会话记录中写入 `compact_boundary`，并发出 `system`/`status`（带 `compact_result`）和
   `system`/`compact_boundary`（带 `pre_tokens`、`post_tokens`）。这一轮以文本为空的 `result` 结束。

`compact()` 读取这些消息：`compact_result: "failed"` 或没有边界都会变成 `TurnFailed`。终端随后打印失败信息并结束
聊天，与失败的一轮相同。这条输入没有发出，保存的消息没有改变，再次选择该对话就从这些消息继续。摘要文本不会
打印；回答之后终端只打印一行 `Context:`。

### 与 Python 第 5 版的差异

| Python `todo_list_assistant_agent` 第 5 版                     | 这里                                                                  |
| -------------------------------------------------------------- | --------------------------------------------------------------------- |
| `chat_model` 之前的 `summarize` 节点，自己调用模型             | `runTurn()` 之前的 `/compact`；由 Claude Code 调用模型                |
| 自己的摘要提示词；摘要请求不带工具                             | Claude Code 的摘要提示词加 `summary-prompt.md`；请求也带着工具 schema |
| 原样保留**最近两轮完整对话**                                   | Claude Code 只原样保留**最近一条回答**（最近几轮的输入进入摘要）      |
| 检查点里的 `RemoveMessage` 更新                                | 会话记录里的 `compact_boundary`；更早的行仍在文件中，但不再加载       |
| 摘要为空或失败时抛出 `SummaryError`                            | `compact_result: "failed"` 或没有边界时抛出 `TurnFailed`              |
| `Context: Earlier conversation summarized; recent turns kept.` | `Context: Earlier conversation summarized; the latest exchange kept.` |
| `data/todos.sqlite`、`data/todo_checkpoints.sqlite`            | `data/todos.sqlite`、`data/todo_claude_home`                          |

需要了解的两个 Claude Code 细节：

- `/compact` 命令的记录（包括我们的规则）会留在历史中，并以"这是本地命令，不是请求"的说明发给模型。它不计入估算。
- 每个 Claude Code 请求都带着很大的系统提示词和工具 schema（本应用约 4,000 token）。一次摘要就是一个同样大小的
  额外请求。在 Groq 免费层（`openai/gpt-oss-20b` 每分钟 8,000 token）上，摘要加上接下来的回答可能触发限流；
  此时聊天以 `TurnFailed` 结束，之后可以恢复该对话。

### 阅读顺序

1. `agent/summaries.ts`：模块注释、`summaryDue()`，然后是 `Summarizer`。
2. `agent/runtime.ts` 中的 `ClaudeSession.compact()` 与 `exchange()`。
3. `agent/prompt-templates/summary-prompt.md`。
4. `console.ts` 中的 `chat()`，以及 `main.ts` 中创建 `Summarizer` 的那一行。
5. `config/summary.ts`。
6. 改名后的 `agent/memory.ts` 与 `agent/tools/todos.ts`。
7. `tests/runtime.test.ts` 末尾的两个新测试。

### 练习

1. 设置 `SUMMARY_TRIGGER_TOKENS=150`，说出一个目标、添加一个待办、说出一个偏好，然后询问目标和偏好。留意
   `Context:` 那一行。
2. 退出后重新启动，选择这个对话再问一次：回答来自摘要。打开 `data/todo_claude_home/projects/` 下的会话记录，
   找到 `compact_boundary` 那一行。
3. 把阈值设为 `1`：为什么前三轮都没有摘要？
4. 说"Clean room is done"：待办不会被删除，也没有状态变化。
5. 设置 `SUMMARY_TRIGGER_TOKENS=abc` 再启动：错误信息会指出这个设置。

### 自查

- 为什么不能用 Claude Code 的自动压缩实现 500 token 阈值？
- 摘要中哪些部分来自 Claude Code，哪些来自 `summary-prompt.md`？
- 做过摘要后 `getSessionMessages()` 返回什么？为什么它正好是下一次估算的输入？
- Python 原样保留几轮？Claude Code 保留多少？
- 为什么当前待办列表不从摘要里取？

### 验证

- `tests/v5.test.ts`（12 个测试）：
  - 全新存储：`data/todos.sqlite` 与 `data/todo_claude_home`，旧的 `study_plans.sqlite` 被忽略；工具名称和
    "Current todo list" 段落；
  - 设置：默认 500，只读本应用的 `.env`，拒绝无效值；
  - 估算（字符数 ÷ 4 + 每条 3，包括工具调用和结果，不含命令记录）、恰好等于阈值的边界、三轮规则、还没有会话记录的情况；
  - 终端在输入之前摘要、在回答之后打印提示；摘要失败时不发送输入并结束聊天。
- `tests/runtime.test.ts`（需显式开启，真实 Claude Code CLI 加模拟 Groq），新增两个测试：
  - 三轮之后执行 `/compact`：摘要请求包含对话和我们的规则；下一次请求带着摘要和最近一条回答，但没有第一条输入；
    边界之后的会话记录重新开始；新进程恢复时只加载摘要；
  - 摘要请求失败：`TurnFailed("The conversation summary failed: ...")`，保存的消息不变。
- 2026-12-04 用真实 Groq key 在临时数据目录中实测，阈值 150。摘要约 150 token，保留了目标、晚上学习的偏好和
  待办，之后的回答正确。第一次运行发现 `gpt-oss-20b` 可能只写 `<analysis>`，Claude Code 会把它整段保留；现在
  规则要求必须写 `<summary>` 块。
- `npm run check` 通过（105 个测试；6 个运行时测试需显式开启）。

## 第 6 版：工具执行历史

### 学习目标与范围

为每个对话保留一份简短的工具运行记录：工具名、请求的参数、实际结果文本和时间。新增第五个只读工具
`get_tool_history`，用户询问时模型用它展示这些记录。原有四个工具、待办存储、对话和滚动摘要保持不变。

Python 第 6 版通过 LangGraph 状态学习这一点：一个带自定义 reducer 的 `tool_history` 字段，由包装
`ToolNode` 的 `call_tools` 节点写入，工具通过注入的 `ToolRuntime.state` 读取。这些在这里都不存在。
Claude Code 自己运行工具，应用无法包装工具的执行。Claude Code 提供的是**每次工具调用前后的 hook 事件**：
调用成功后触发 `PostToolUse`，失败后触发 `PostToolUseFailure`。它们就是应用观察工具的地方，也是本版的
主要学习点。

记录不能放进 Claude Code 的会话记录（相当于 Python 的检查点）：应用无法往里面加入自己的数据。记录放在
应用自己的 SQLite 文件 `data/tool_history.sqlite` 中，以对话的会话 ID 区分。与 Python 一样，每个对话保留
十条。

### 组件图

橙色部分是新增或修改的。

```mermaid
flowchart TD
    IN[console.ts：一次输入] --> RUN[ClaudeSession.runTurn]
    RUN --> C["Claude Code CLI（自带）：<br/>ReAct 循环，运行工具"]
    C -->|工具调用| F["进程内 MCP 服务器：<br/>time、calculator、save_todo、delete_todo、<br/>get_tool_history"]
    F -->|结果| C
    C -->|"PostToolUse（结果）<br/>PostToolUseFailure（错误）"| H[hooks.ts：toolHistoryHooks]
    H -->|"record()，查询除外"| TH["tool-history.ts：ToolHistory<br/>（绑定到本对话）"]
    TH <--> DB[(data/tool_history.sqlite<br/>每个对话最新十条)]
    F -->|"get_tool_history：load()"| TH
    C -->|POST /v1/messages| G[Groq 桥接器] --> M[Groq 模型]
    C <--> TR[("Claude Code 会话记录<br/>（消息；摘要会隐藏较早的部分）")]
    classDef changed fill:#fff3df,stroke:#c76a00,stroke-width:2px;
    class F,H,TH,DB changed;
```

### Claude Code 自带的与应用代码

| 部分                                                   | 由谁提供                                                     |
| ------------------------------------------------------ | ------------------------------------------------------------ |
| 运行工具，把结果送回模型                               | Claude Code（从 V1 起）                                      |
| 每次调用后回调应用，带上结果或错误                     | Claude Code（`PostToolUse`／`PostToolUseFailure` hook 事件） |
| hook 输入：工具名、输入、结果或错误、ID、`duration_ms` | Claude Code                                                  |
| 会话记录里的工具请求和结果                             | Claude Code（未使用：摘要后应用看不到较早的部分）            |
| 记录包含什么、十条上限、存储                           | 应用代码（`agent/tool-history.ts`）                          |
| 排除查询本身、把 hook 输入转成记录                     | 应用代码（`agent/hooks.ts` 中的 `toolHistoryHooks()`）       |
| `get_tool_history` 工具及其提示词段落                  | 应用代码（`agent/tools/history.ts`、`system-prompt.md`）     |

### 相对第 5 版的变化

| 文件                                                    | 变化                                                                                           |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `agent/tool-history.ts`                                 | 新增：`ToolHistory`，含 `record()` 和 `load()`，表 `tool_history`，每个对话保留十条            |
| `agent/hooks.ts`                                        | 新增 `toolHistoryHooks()`：写入记录的 `PostToolUse` 与 `PostToolUseFailure` 回调               |
| `agent/tools/history.ts`                                | 新增：`get_tool_history` 工具，绑定到一个对话的 `ToolHistory`                                  |
| `agent/tools/index.ts`                                  | `createToolServer(todosDatabase, history)` 提供五个工具                                        |
| `agent/runtime.ts`                                      | `buildOptions(..., history)` 在 `UserPromptSubmit` 旁注册这两个 hook                           |
| `agent/prompt-templates/system-prompt.md`               | 新增 "Reviewing tool history" 一节，取自 Python 模板                                           |
| `config/app.ts`、`main.ts`                              | `toolHistoryDatabase()` = `data/tool_history.sqlite`；每次运行为所选对话创建一个 `ToolHistory` |
| `tests/v6.test.ts`、`tests/runtime.test.ts`、较早的测试 | 新增检查；较早的测试传入 history，并期望五个工具                                               |

### 记录是怎样产生的

对话中的每次工具调用结束后、Claude Code 再次请求模型之前，它会在本进程中调用两个 hook 之一：

1. **`PostToolUse`**：调用成功。`tool_response` 是工具返回的内容；对我们的进程内工具来说是文本块列表，
   拼接后成为记录的 `result`。
2. **`PostToolUseFailure`**：调用失败。`error` 是模型收到的文本：结果标记为 `isError` 时是工具自己的消息
   （例如 `The divisor must not be zero.`），参数不符合工具 schema 时是 Claude Code 的消息
   （`MCP error -32602: Input validation error: ...`）。错误按结果记录，从不记成成功。

`toolHistoryHooks()` 把 hook 输入转成一条记录：去掉 Claude Code `mcp__todo__` 前缀的 `tool_name`、
请求时的 `tool_args`、`result`，以及写入记录时带 UTC 偏移的本地时间 `timestamp`。`get_tool_history`
本身的调用会被跳过，所以查询既不占用十个位置，也不会把之前的查询嵌进后面的记录。`ToolHistory.record()`
在一个事务中插入新行，并删除本对话最新十条之外的行。

如果历史文件无法写入，hook 打印 `Tool history: ...` 后正常返回：缺一条记录不能让用户的这一轮失败。
普通聊天不调用工具，也不会新增记录。

记录不在会话记录里，因此：

- **摘要**不会碰它们。`/compact` 之后，较早工具调用的消息不见了，但记录还在。
- **重启**：同一对话的新进程用同一个会话 ID 创建 `ToolHistory`，读到同样的行。其他对话只看到自己的记录。
- **未完成的一轮**：在模型调用失败之前已完成的工具当时就被记录了。恢复时只会把保存的结果再发一次，
  不会重新运行工具，所以不会重复记录。

### 通过工具读取历史

模型用 `{}` 调用 `get_tool_history`，不提供对话 ID：进程内工具的处理函数不知道是哪个会话调用了它，
所以 `main.ts` 为所选对话创建一个 `ToolHistory`，并把同一个对象交给工具服务器和 hook。工具以 JSON
返回 `load()` 的结果，从旧到新；空列表表示没有记录。它不修改历史，也不执行记录中的调用，并打印
`Tool: Reading recent tool history.`。

需显式开启的运行时测试检查了关键的顺序：同一次输入里，先保存、在后续的模型步骤中再查询，查询已经能看到
这次保存，因为 hook 在 Claude Code 把保存结果送回模型之前就已运行。

### 与 Python 第 6 版的差异

| Python `todo_list_assistant_agent` V6                    | 这里                                                                         |
| -------------------------------------------------------- | ---------------------------------------------------------------------------- |
| 带 `add_tool_history` reducer 的 `tool_history` 状态字段 | `data/tool_history.sqlite` 中的行；`record()` 在一个事务中插入并裁剪         |
| `call_tools` 包装 `ToolNode`，按 `tool_call_id` 匹配结果 | `PostToolUse`／`PostToolUseFailure` hook，每次一个调用                       |
| 与消息、摘要一起存进检查点数据库                         | 单独的文件，以会话 ID 区分；会话记录无法保存应用数据                         |
| 查询读取注入的 `ToolRuntime.state`                       | 创建工具服务器时，查询就绑定到所选对话                                       |
| `config/agent.py` 中的 `tool_history_limit = 10`         | `agent/tool-history.ts` 中的 `TOOL_HISTORY_LIMIT = 10`                       |
| 记录 `ToolNode` 处理后的错误文本                         | 记录 hook 的 `error`：工具的 `isError` 文本或 Claude Code 的校验消息         |
| `tool_name` 形如 `save_todo`                             | 相同：去掉了 Claude Code 的 `mcp__todo__` 前缀                               |
| 时间戳精确到微秒                                         | 精确到毫秒，同样是本地时间加偏移                                             |
| 工具描述：同一批的记录在整批完成后才出现                 | "Tools requested together with this lookup may not be recorded yet."（见下） |

提示词段落与 Python 原文相同。工具描述取自 Python，改了两句："including restored checkpoints" 改为
"including records saved before a restart"，以及上表中关于同一批的那句。Python 的图要等整批工具都结束才
合并记录；Claude Code 则在每次调用后调用 hook。查询与另一个调用出现在同一次模型回复里时能否看到它，
取决于 Claude Code 的执行顺序，这一点没有测试，所以措辞保持谨慎，并保留 Python 的建议：在后续步骤再查询。

`save_todo` 和 `delete_todo` 的结果包含修改后的全部待办（V2 的差异），所以它们的记录也包含。

Python 第 6 版还把摘要设置从 `.env` 移到 `config/agent.py`，设置了图的 `recursion_limit`，并重命名了模块。
这些都没有照搬：`SUMMARY_TRIGGER_TOKENS` 仍在本应用的 `.env` 中（V5 的练习要用它），步数上限对应的是
Claude Code 的 `maxTurns`，计划在 V9 加入。

### 阅读顺序

1. `agent/tool-history.ts`：模块注释、`ToolCallRecord`，然后是 `ToolHistory`。
2. `agent/hooks.ts` 末尾的 `toolHistoryHooks()` 和 `responseText()`。
3. `agent/tools/history.ts` 和 `system-prompt.md` 的新段落。
4. `main.ts` 中 `ToolHistory` 的几行，以及 `buildOptions()` 的 `hooks` 选项。
5. `tests/v6.test.ts`，然后是 `tests/runtime.test.ts` 末尾的两个新测试。

### 练习

1. 先让它做一个多步计算，再问"Which tools ran? Show their arguments and times."，把回答和
   `data/tool_history.sqlite` 中的行对照。
2. 发一句普通聊天，再问一次：没有新记录。
3. 连续查询两次历史：查询本身不会被记录。
4. 让它除以零，再查询历史：失败连同它的消息被记录下来。
5. 退出，选择同一个对话再问一次；然后新建一个对话，在那里问。
6. 让工具调用超过十次：留下的是哪些记录？
7. 设置 `SUMMARY_TRIGGER_TOKENS=150`，等摘要发生后再查询历史。

### 自查

- 为什么应用不能像 Python 的 `call_tools` 节点那样记录工具？
- 结果标记为 `isError` 时运行的是哪个 hook，记录的是哪段文本？
- 为什么不从 Claude Code 的会话记录里读取这些记录？
- `get_tool_history` 怎么知道自己服务的是哪个对话？
- 为什么查询本身不计入历史？

### 验证

- `tests/v6.test.ts`（13 个测试）：
  - 存储：初始为空，四个字段从旧到新，带偏移的本地时间戳，每个对话保留十条，其他对话的记录分开，
    新实例读取同一文件，独立于待办的文件；
  - hook：成功调用记录去掉前缀的工具名和结果文本，失败调用记录错误，跳过查询，无法写入时只报告不失败，
    与 `UserPromptSubmit` 一起注册；
  - 工具：返回 JSON，不新增记录，看不到其他对话，文件无法读取时返回失败的工具结果，提示词段落。
- `tests/runtime.test.ts`（需显式开启，真实 Claude Code CLI 加模拟 Groq），两个新测试：
  - 同一次输入中先保存再查询：查询已经看到这次保存；除以零通过 `PostToolUseFailure` 连同消息被记录；
    查询本身不被记录；同一对话的新进程读到两条记录；另一个对话读到 `[]`；
  - 包含一次保存的三轮之后执行 `/compact`：下一个请求中保存的消息已经不在，查询仍返回它的记录。
- 对随包附带的 Claude Code CLI 2.1.332（SDK 0.3.332）做了探测，确认了这里用到的 hook 输入：进程内工具的
  `tool_response` 是文本块列表；`isError` 结果和 schema 校验失败都会触发 `PostToolUseFailure`。
- `npm run check` 通过（118 个测试；8 个运行时测试需显式开启，在 `TODO_TEST_CLAUDE_RUNTIME=1` 下通过）。
  本版没有做真实 Groq 检查。

## 第 7 版：工具观察与人工审批

### 学习目标与范围

学习围绕一次工具调用的两层：**外层审批**决定这次调用能不能运行，**内层观察**在被允许的调用开始和结束时打印
信息。删除待办现在需要在终端里由人决定；时间、计算、保存和历史查询照常运行。五个工具、待办字段、对话、
摘要和工具历史都不变。

Python 第 7 版在 `ToolNode` 外组合两个包装器（`approve_tool_call` 在 `observe_tool_call` 外面），用 LangGraph
的 `interrupt()` 暂停，把待审批的请求存进检查点，再用 `Command(resume=...)` 恢复；每个调用一个 `@task`，
避免已完成的调用被重新执行。这里外层已经存在：Claude Code 运行工具之前会做一次**权限判定**，最后一步就是
应用的 `canUseTool` 回调。内层包装我们自己的工具处理函数，Claude Code 只在调用被允许之后才会调用它。这里
没有 interrupt，也没有检查点：审批发生在**正在运行的这一轮之内**，Claude Code 在等待回调返回。

### 组件图

橙色部分是新增或修改的。

```mermaid
flowchart TD
    M[Groq 模型请求工具] --> C["Claude Code CLI（自带）"]
    C --> PRE[PreToolUse hook：这里没有]
    PRE --> RULES["权限规则：allowedTools = []<br/>权限模式：default"]
    RULES --> CAN["approval.ts：canUseTool 回调"]
    CAN -->|"其他本地工具"| ALLOW[允许]
    CAN -->|"delete_todo"| ASK["console.ts：ApprovalPrompt.ask<br/>Approve this call? [y/n/exit]"]
    ASK -->|y| ALLOW
    ASK -->|n| DENY["拒绝：未执行<br/>记录拒绝"]
    ASK -->|"exit、Ctrl+C、Ctrl+D"| STOP["拒绝并中断：这一轮停止<br/>记录，结束对话"]
    ALLOW --> OBS["tools/index.ts：observed()<br/>Tool call started / finished"]
    OBS --> H[工具处理函数]
    H --> POST["PostToolUse / PostToolUseFailure<br/>记录（V6）"]
    POST --> C
    DENY --> C
    C -->|工具结果或拒绝| M
    classDef changed fill:#fff3df,stroke:#c76a00,stroke-width:2px;
    class RULES,CAN,ASK,DENY,STOP,OBS changed;
```

### Claude Code 自带的与应用代码

| 部分                                             | 由谁提供                                                            |
| ------------------------------------------------ | ------------------------------------------------------------------- |
| 每次调用前按固定顺序判定能否运行                 | Claude Code（权限判定）                                             |
| 对尚未决定的调用回调应用并等待答复               | Claude Code（`canUseTool`，带 `toolUseID` 和 `mcpServer.source`）   |
| 从不运行被拒绝的调用；把拒绝作为工具错误交给模型 | Claude Code                                                         |
| 拒绝时带 `interrupt: true` 就停止这一轮          | Claude Code                                                         |
| 每次进程内工具调用的元数据里带调用 ID            | Claude Code（`_meta["claudecode/toolUseId"]`）                      |
| 哪些工具需要审批、提示和答复                     | 应用代码（`agent/approval.ts`、`console.ts` 中的 `ApprovalPrompt`） |
| 带状态和耗时的开始、结束行                       | 应用代码（`agent/tools/index.ts` 中的 `observed()`）                |
| 被拒绝调用的历史记录                             | 应用代码（`approvalCallback()`；被拒绝的调用不会触发任何 hook）     |

### 相对第 6 版的变化

| 文件                                                             | 变化                                                                                     |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `agent/approval.ts`                                              | 新增：`APPROVAL_TOOLS = ["delete_todo"]`、`approvalCallback()`、决定的类型和拒绝文本     |
| `agent/runtime.ts`                                               | `buildOptions(config, bridge, conversation, services)`；`allowedTools: []`、`canUseTool` |
| `agent/tools/index.ts`                                           | `observed()` 包装每个处理函数；`localToolName()` 由 hook 和审批共用                      |
| `agent/tool-history.ts`、`agent/hooks.ts`                        | `tryRecord()`：存储失败时打印而不抛出，hook 和审批都用它                                 |
| `console.ts`、`main.ts`                                          | `ApprovalPrompt` 在这一轮中询问；在提示处离开会用专门的消息结束对话                      |
| `system-prompt.md`、`tools/todos.ts`、`tools/history.ts`         | Python V7 的审批说明；`delete_todo` 和 `get_tool_history` 的描述提到审批和被拒绝的请求   |
| `tests/v7.test.ts`、`tests/services.ts`、`tests/runtime.test.ts` | 新增检查；较早的测试用一个辅助函数构造 services                                          |

### 权限判定

对每次工具调用，Claude Code 按以下顺序判定能否运行：

1. **`PreToolUse` hook** 可以允许、拒绝或修改调用（这里没有用）。
2. **权限规则**：`allowedTools` 中的条目预先批准一个工具，`disallowedTools` 禁止它。
3. **权限模式**（这里是 `default`，不会因模式而批准任何调用）。
4. **`canUseTool`**：处理仍未决定的调用。

对随包附带的 CLI 做的探测显示了一次调用的完整顺序：`PreToolUse`，然后 `canUseTool`，然后工具处理函数，
然后 `PostToolUse`。所以 `PreToolUse` hook 不能充当内层观察者：它在审批之前运行。

选项不预先批准任何工具（`allowedTools: []`），所以每次调用都会到达回调。`approvalCallback()` 直接放行其他
本地工具，遇到 `delete_todo` 询问用户，不是本进程自己服务器（`mcpServer.source === "sdk"`）的工具一律拒绝。
在 `allowedTools` 里预先批准其他工具也可以，但 SDK 会在每次启动时警告这些规则遮蔽了 `canUseTool`，所以
保留回调作为唯一的决定点。

### 这一轮之内的审批

`ApprovalPrompt.ask` 打印请求并等待：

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

- `y`/`yes`：允许。处理函数在观察者内部运行，`PostToolUse` 记录它。
- `n`/`no`：用 Python 的拒绝文本拒绝（"The user rejected this tool call. It was not executed. Do not retry ..."）。
  模型把它读作失败的工具结果，可以向用户解释。被拒绝的调用不会触发任何 hook，所以回调自己把拒绝记入工具历史。
- `exit`/`quit`、Ctrl+C 或 Ctrl+D：带 `interrupt: true` 拒绝。Claude Code 停止这一轮
  （`error_during_execution`），并给模型它自己的"用户不想继续"的结果；下一次输入前面会多一行
  `[Request interrupted by user for tool use]`。这次调用被记为未执行，终端打印
  `The tool call was not approved or executed, and this turn stopped.`，对话结束。下次启动时会提示最后一轮
  没有完成，与 V4 相同。
- 其他输入会再问一次。答复会去掉首尾空格且不区分大小写；它们从不成为聊天消息。

与 Python 的差别很重要：待审批的请求**不会被保存**。Claude Code 在这一轮里等待回调，进程退出时，等待中的
调用也随之结束。Python 把 interrupt 保存在检查点里，重启后再次显示；这里离开就等于拒绝这次调用，用户如果
仍想删除，之后再提一次。

Python 还需要每个调用一个 `@task`，免得暂停后重新执行同一批中已完成的调用。Claude Code 在产生每个工具结果时
就把它写进会话记录，恢复未完成的一轮时只会把保存的结果再发一次，不会重新运行工具（V4）。一次回复请求多个
受保护的调用时会逐个询问；模拟模型每次回复只发一个调用，所以这种情况没有测试。

### 观察

`observed()` 包装进程内服务器的每个处理函数：打印 `Tool call started: name=..., id=...`，运行处理函数一次，
再打印 `Tool call finished: name=..., id=..., status=..., elapsed=...s`。状态是 `success`；结果标记为 `isError`
时是 `error`（例如除以零）；处理函数抛出异常时是 `exception`，异常随后继续交给 Claude Code。调用 ID 来自
Claude Code 随每次进程内调用发送的元数据。因为 Claude Code 只在权限判定之后才调用处理函数，等人决定的时间
从不计入，被拒绝的调用也不会打印任何内容。

有两样东西在观察者之外：参数不符合 schema 的调用在到达处理函数之前就失败了（`PostToolUseFailure` 仍会记录它）；
`PostToolUse` 输入中 Claude Code 自己的 `duration_ms` 也可以用来计时。

### 与 Python 第 7 版的差异

| Python `todo_list_assistant_agent` V7                          | 这里                                                                          |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `approve_tool_call` 包装器在 `observe_tool_call` 外面          | Claude Code 的权限判定（`canUseTool`）在包装处理函数的 `observed()` 外面      |
| `interrupt()` 保存待审批请求；重启后再次显示                   | 这一轮等待回调；离开即拒绝调用并停止这一轮                                    |
| `Command(resume={interrupt_id: {"approved": bool}})`           | 回调返回 allow 或 deny                                                        |
| 每个调用的 `@task` 结果避免重复已完成的调用                    | 不需要：结果在会话记录里，恢复时不会重新运行工具                              |
| `config/agent.py` 中的 `approval_tools`                        | `agent/approval.ts` 中的 `APPROVAL_TOOLS`                                     |
| 在提示处退出："Approval is still pending..."                   | "The tool call was not approved or executed, and this turn stopped."          |
| 待审批的请求没有历史记录                                       | 被拒绝或被放弃的请求记为未执行                                                |
| `perf_counter()`，ToolMessage 状态 `success`/`error`/`command` | `performance.now()`，`isError` → `error`；这里没有 `command`                  |
| "the graph pauses for separate human approval"                 | `delete_todo` 描述中写作 "the application pauses for separate human approval" |

提示词中的几行与 Python 相同。`get_tool_history` 的描述加入了 Python 关于被拒绝请求的那句，其余保持 V6 的措辞。

### 阅读顺序

1. `agent/approval.ts`：模块注释（权限判定顺序），然后是 `approvalCallback()`。
2. `buildOptions()`（`agent/runtime.ts`）中的 `allowedTools` 和 `canUseTool`。
3. `console.ts` 中的 `ApprovalPrompt` 以及 `chat()` 里 `approvals?.left` 的分支。
4. `agent/tools/index.ts` 中的 `observed()`。
5. `tests/v7.test.ts`，然后是 `tests/runtime.test.ts` 中的两个审批测试。

### 练习

1. 保存一条待办，要求删除它并回答 `y`。依次找出审批的几行、开始和结束行，以及回答。
2. 换成 `n` 再来一次：待办还在。问"Which tools ran?"，比较被拒绝的记录和实际执行的记录。
3. 在提示处回答 `exit`。重新启动并选择这个对话：终端说了什么？模型对那次被拒绝的调用知道什么？
4. 让它除以零：结束行显示什么状态？为什么不是 `exception`？
5. 在一份临时副本里把 `"mcp__todo__delete_todo"` 加进 `allowedTools`：为什么不再询问用户？启动时 SDK 打印了什么？

### 自查

- Claude Code 按什么顺序判定一次调用能否运行？`canUseTool` 在哪一步？
- 为什么观察者是包装处理函数的函数，而不是 `PreToolUse` hook？
- 为什么回调必须自己记录拒绝？
- 进程退出时，等待中的审批会怎样？Python 有什么不同？
- 为什么这一版不需要类似 Python 每个调用一个 `@task` 的机制？

### 验证

- `tests/v7.test.ts`（9 个测试）：回调不询问就放行其他本地工具；询问 `delete_todo` 时带上名称、调用 ID 和参数；
  批准后原样允许；拒绝并记录；带 `interrupt` 拒绝并记录离开；拒绝其他服务器的工具；提示遇到未知答复会再问，
  把 `exit`、`quit`、Ctrl+C 和 Ctrl+D 当作离开；这一轮被停止后对话结束；选项不预先批准任何工具并设置了
  `canUseTool`；提示词和描述文本。
- `tests/runtime.test.ts`（需显式开启，真实 Claude Code CLI 加模拟 Groq），两个新测试：处理函数开始之前就询问
  审批，删除随后发生；拒绝后待办保留，处理函数从未开始，模型收到拒绝文本；放行的工具不会被询问，除以零以
  `status=error` 结束；历史依次包含删除、拒绝和失败的计算；在提示处离开会停止这一轮，待办保留，会话记录
  停在未完成状态。
- 对随包附带的 Claude Code CLI 2.1.332（SDK 0.3.332）做了探测：顺序是 `PreToolUse` → `canUseTool` → 处理函数
  → `PostToolUse`；回调拒绝的调用不会触发 `PostToolUseFailure` 或 `PermissionDenied` hook；调用 ID 在处理函数的
  `_meta` 里；以及上文描述的被中断的一轮。
- `npm run check` 通过；在 `TODO_TEST_CLAUDE_RUNTIME=1` 下所有运行时测试通过。本版没有做真实 Groq 检查。

## 第 8 版：结构化的待办安排草案

### 学习目标与范围

学习把模型生成的结构化数据作为确定性程序逻辑的输入。新功能在用户给出的总预算内，为同一天的指定任务建议
时长。它不会把普通回复都套进 schema。待办记录仍然恰好有 project/minutes/date 三个字段，已有的待办和对话
保持原样。另一个新工具 `list_todos` 以普通 JSON 读取已保存的待办，由模型展示。

Python 第 8 版在图里加了一个草案节点：请求工具只接收约束条件，草案节点用
`with_structured_output(..., method="json_mode")` 调用模型，用 Pydantic 和业务规则校验，写出一条格式化的
`AIMessage` 后结束这次运行；草案保存在检查点的 State 中。这里由 Claude Code 的三项功能承担这些位置：

- 单独一次性 `query()` 上的 **`outputFormat`**：Claude Code 给模型提供一个 `StructuredOutput` 工具，其输入
  schema 就是我们的 JSON Schema；Claude Code 按它检查这次调用，并把对象作为结果的 `structured_output` 返回。
- 工具结果 `_meta` 中的 **`claude/endTurn`**：Claude Code 在这个结果处结束这一轮，之后不再调用模型，草案按
  生成的样子显示。
- V7 已有的 **`canUseTool`**：拒绝不是单独一批的草案请求。

业务检查、草案存储、批次记录和回复文本是应用代码。

### 组件图

橙色部分是新增或修改的。

```mermaid
flowchart TD
    U[终端输入] --> H["UserPromptSubmit hook<br/>已保存的待办 + 最新草案"]
    H --> C["Claude Code CLI（自带）"]
    C --> M[经桥接器访问的 Groq 模型]
    M -->|带工具调用的回复| B["桥接器记录这一批<br/>tool-batches.ts"]
    B --> C
    C --> P["canUseTool：draftRequestScreen()<br/>然后审批（V7）"]
    P -->|混合批次| X["拒绝并记录<br/>什么都不执行"]
    P -->|单独一批| T["generate_todo_draft 处理函数"]
    T --> Q["单独的 query()，带 outputFormat<br/>StructuredOutput 工具，不重试"]
    Q --> V["todoDraftSchema + validateDraft()"]
    V --> S["drafts.ts：每个对话的最新草案"]
    V --> R["带 claude/endTurn 的工具结果<br/>就是回复；这一轮结束"]
    R --> E[终端打印草案]
    C -->|之后明确要求保存| DB[save_todo：待办数据库]
    classDef changed fill:#fff3df,stroke:#c76a00,stroke-width:2px;
    class H,B,P,X,T,Q,V,S,R changed;
```

### Claude Code 自带的与应用代码

| 部分                                              | 由谁提供                                                        |
| ------------------------------------------------- | --------------------------------------------------------------- |
| 带 `StructuredOutput` 工具的 JSON Schema 输出模式 | Claude Code（`outputFormat`）                                   |
| 按 schema 检查模型的输出                          | Claude Code（失败结果为 `error_max_structured_output_retries`） |
| schema 不符后的修复重试                           | Claude Code（`MAX_STRUCTURED_OUTPUT_RETRIES`）；这里关闭        |
| 在一个工具结果处结束这一轮，之后不再调用模型      | Claude Code（成功结果上的 `_meta["claude/endTurn"]`）           |
| 每次调用运行前询问权限判定                        | Claude Code（`canUseTool`，V7）                                 |
| 严格的记录检查和用户的要求                        | 应用代码（`agent/schemas.ts`）                                  |
| 草案提示词、单独的查询和回复文本                  | 应用代码（`agent/draft.ts`、`draft-prompt.md`）                 |
| 每个对话的最新草案及其上下文段落                  | 应用代码（`agent/drafts.ts`、`hooks.ts`、`prompts.ts`）         |
| 知道哪些调用来自同一次回复；单独一批的规则        | 应用代码（桥接器的观察函数、`agent/tool-batches.ts`）           |
| `list_todos`                                      | 应用代码（`agent/tools/todos.ts`）                              |

### 相对第 7 版的变化

| 文件                                                              | 变化                                                                            |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `agent/schemas.ts`                                                | 新增：`todoDraftSchema`、`todoDraftRequestShape`、`validateDraft()`             |
| `agent/draft.ts`                                                  | 新增：`claudeDraftGenerator()`（一次性查询）、`createDraft()`（检查与回复文本） |
| `agent/drafts.ts`、`config/app.ts`                                | 新增：`data/todo_drafts.sqlite` 中的 `TodoDrafts`，每个对话一份草案             |
| `agent/tools/draft.ts`、`agent/tools/todos.ts`                    | 新工具 `generate_todo_draft` 和 `list_todos`                                    |
| `agent/tool-batches.ts`、`agent/model/bridge.ts`                  | 新增：桥接器报告每次回复的工具调用；`draftRequestScreen()`                      |
| `agent/approval.ts`                                               | `approvalCallback()` 接收一个可在审批前拒绝调用的检查函数                       |
| `agent/hooks.ts`、`agent/prompts.ts`                              | 每次输入还会带上最新草案，或说明没有草案                                        |
| `agent/runtime.ts`                                                | `draftOptions()`；由工具结束的一轮以该工具的文本作为回复                        |
| `agent/conversations.ts`                                          | 以成功草案结束的一轮算作已完成                                                  |
| `system-prompt.md`、`draft-prompt.md`                             | Python V8 的列出待办和草案两节；草案提示词                                      |
| `tests/v8.test.ts`、`tests/runtime.test.ts`、`tests/mock-groq.ts` | 新检查；模拟模型可以在一次回复中返回多个工具调用                                |

### 两层校验

`todoDraftRequestShape` 是工具的参数 schema，所以在处理函数运行前由 Claude Code 的 MCP 校验检查：任务名
互不相同、非空且没有首尾空格，日期是真实的 `YYYY-MM-DD`，预算在 1–1440 之间。处理函数再要求每个任务至少
一分钟。这些是外层模型从用户那里抄来的约束；它是否理解请求、是否准确照抄，仍取决于模型。

生成的草案要检查两次。Claude Code 按 JSON Schema 检查 `StructuredOutput` 调用（schema 由 Zod schema 经
`z.toJSONSchema` 生成，采用 Claude Code 使用的 draft-07 方言）。应用随后用 `todoDraftSchema` 解析：严格对象、
整数、非空名称和真实日期，这些 JSON Schema 无法完全表达；`validateDraft()` 再检查用户的要求：每个请求的
任务恰好一次，每条待办都用请求的日期，总时长不超出预算。70 + 30 分钟是有效的记录，却违反了 90 分钟的请求。

### 生成与展示

`claudeDraftGenerator()` 为每份草案运行一个单独的 Claude Code 进程：没有我们的工具，没有 hook，
`persistSession: false`，同样的模型和桥接器。它的系统提示词是 Python 的草案提示词加上 JSON Schema，用户消息
是被接受的请求的 JSON。`MAX_STRUCTURED_OUTPUT_RETRIES=0` 关闭 Claude Code 的修复重试：与 Python 一样只有一次
模型请求。纯文本、不符合 schema 或被截断的调用，都会让这次查询以 `error_max_structured_output_retries` 结束。

处理函数保存有效的草案，并带着 `claude/endTurn` 返回它的文本。结果消息于是 `result` 为空、`stop_reason` 为
`"tool_use"`，`ClaudeSession` 就用最后一个工具结果的文本作为回复：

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

失败（模型出错、不符合 schema 或违反要求）同样结束这一轮，回复为 "Could not create a valid draft. Draft
generation did not save any todos. Details: ..."。它也是成功的结果，因为 Claude Code 从不在错误结果处结束
一轮。没有重试，也没有部分草案。

### 最新草案

草案保存在 `data/todo_drafts.sqlite`，每个对话一行。它不属于会话记录，所以重启和摘要后仍在。每次输入都会在
已保存的待办之后，以 "# Latest validated proposal" 带上它，措辞与 Python 相同：这是候选安排，不是已保存的
记录，只有用户明确要求保存才能调用 `save_todo`。没有草案时这一段也会说明，免得把历史中仍可见的旧建议当成
当前的。新的请求会在生成之前清除草案，所以替换失败后不会留下草案。之后说"保存它"时，模型用 `save_todo`
逐条执行，每次写入各自提交。

### 单独一批

草案会结束这一轮，所以与它一起请求的调用会失去后续步骤，同一次回复中的保存会在草案显示之前就写入。Python
在任何工具运行之前拒绝整批。Claude Code 的权限判定和 hook 一次只看一个调用，询问第一个调用时会话记录里也还
没有这一批。桥接器却有：它比 Claude Code 先看到模型的整个回复，于是把这次回复的调用报告给 `ToolBatches`，
`canUseTool` 中的 `draftRequestScreen()` 再查每个调用所在的批次：

- 含有草案请求的批次会清除旧草案。
- 如果这一批还有其他调用，每个调用都以 Python 的消息（"Call generate_todo_draft alone in its batch. No tools
  in this batch were executed."）被拒绝并记入工具历史，审批提示不会出现。

这一批的每个调用都会到达 `canUseTool`，所以每个都被拒绝，每个结果都带着 Python 的说明；没有调用被执行。

Groq 模拟服务给工具调用固定宽度的 ID（`call_001_00`、`call_001_01`）。如果一批中某个 ID 是另一个的前缀
（`call_1` 和 `call_1_1`），Claude Code 会把结果放错，给后面的调用发送"[Tool result missing due to internal
error]"。Groq 的随机 ID 不会这样重叠。早先的模拟服务会，起初看起来像是 Claude Code 对被拒绝调用的规则；
这在实现第 10 版时得到更正。

### 与 Python 第 8 版的差异

| Python `todo_list_assistant_agent` V8                   | 这里                                                                          |
| ------------------------------------------------------- | ----------------------------------------------------------------------------- |
| 请求工具，然后是图中的草案节点                          | 一个处理函数：校验、生成、检查、保存并返回回复                                |
| `with_structured_output(method="json_mode")` + Pydantic | `outputFormat` JSON Schema（`StructuredOutput` 工具）+ Zod                    |
| 草案提示词："Return JSON only, with no ... tool calls"  | "... by calling the StructuredOutput tool once, with no ... other tool calls" |
| 检查原始 `finish_reason` 以发现截断和过滤               | 被截断的调用通不过 schema 检查，按不符合 schema 报告                          |
| 草案节点写一条 `AIMessage`，然后 END                    | 带 `claude/endTurn` 的工具结果；终端打印它                                    |
| API 失败向上抛出；之后恢复草案节点                      | API 失败以说明结束这一轮；再问一次                                            |
| 检查点 State 中的 `todo_draft`                          | `data/todo_drafts.sqlite`，每个对话一行                                       |
| 历史记录 "Draft request accepted..."                    | 历史记录回复：草案或说明                                                      |
| 失败的草案是一条 `AIMessage`；请求工具是成功的          | 失败的草案是成功的工具结果（观察状态 `success`）：只有这样才能结束一轮        |

提示词和工具文本与 Python 相同，只是 "the graph" 改成了 "the application"，草案提示词的输出一行点明了
StructuredOutput 工具。关于已保存待办的几条保留本应用的措辞：列表随每次输入到达。

### 阅读顺序

1. `agent/schemas.ts`：两个 schema 和 `validateDraft()`。
2. `agent/draft.ts`：`claudeDraftGenerator()`，然后 `createDraft()`。
3. `agent/tools/draft.ts`，以及 `agent/runtime.ts` 中的 `draftOptions()` 和 `toolResultText()`。
4. `agent/drafts.ts` 和 `agent/hooks.ts` 中的 `draftContext()`。
5. `agent/tool-batches.ts`、`agent/model/bridge.ts` 中的观察函数，以及 `agent/approval.ts` 中的检查。
6. `tests/v8.test.ts`，然后是 `tests/runtime.test.ts` 中的两个草案测试。

### 练习

1. 要求 2026-11-09 在 90 分钟内安排 Python 和 English，不保存。查看 `data/todo_drafts.sqlite`，确认
   `data/todos.sqlite` 没有变化。
2. 在测试中让草案模型对 90 分钟的请求给出 70 + 30 分钟，观察业务检查拒绝一份结构有效的草案。
3. 改成字符串时长、缺少任务、错误日期，或者用纯文本代替 StructuredOutput 调用。分别是哪一层拒绝的？
4. 重新启动，选择这个对话，问你建议了什么，再要求保存其中一项。模型用了哪个工具？审批提示出现了吗？
5. 在一份 `draftOptions()` 的副本里把 `MAX_STRUCTURED_OUTPUT_RETRIES` 设为 2，重做练习 3。有多少次草案请求
   到达了模拟模型？
6. 让模拟模型在一次回复中同时返回保存和草案请求。模型对每个调用读到了什么？工具历史显示什么？
7. 把 `list_todos` 和普通聊天与草案路径比较：哪些需要输出 schema？

### 自查

- Claude Code 对草案检查了什么？什么只有应用能检查？
- 为什么草案查询是单独的 `query()`，而不是聊天会话的一种模式？
- 工具怎样结束这一轮？为什么失败的草案不能是错误结果？
- 为什么草案保存在会话记录之外？
- 为什么是桥接器而不是 hook 知道哪些调用是一起来的？

### 验证

- `tests/v8.test.ts`（19 个测试）：严格的记录和请求约束；业务拒绝（预算、缺少或重复的任务、日期）；回复文本
  和失败说明；工具保存有效草案并带 `claude/endTurn`，失败后不保留草案，预算低于每个任务一分钟时不生成就拒绝；
  每个对话的草案存储及其上下文段落（有、无、不可读）；经过完整权限回调的批次检查（单独的请求运行并清除旧草案；
  混合批次被拒绝、被记录且不会到达审批提示）；批次记录的大小；桥接器在应答前报告回复中的调用；`list_todos`
  的筛选与错误；以草案结束的一轮算作已完成；`draftOptions()`（无工具、无会话记录、不重试、只有桥接器令牌）；
  提示词文本。
- `tests/runtime.test.ts`（需显式开启，真实 Claude Code CLI 加模拟 Groq），两个新测试：一次带草案提示词、
  schema 和请求的结构化查询；草案作为回复，之后没有模型调用；没有写入待办；对话算作已完成；下一次输入带上
  草案；超出预算的替换被说明并清除草案；不符合 schema 的输出不重试。另一个是保存与草案请求混在一起：两者都
  不执行，两者都收到 Python 的说明，两者都被记录，草案查询从未发出。
- 对随包附带的 Claude Code CLI 2.1.332（SDK 0.3.332）做了探测：`outputFormat` 会加入 `StructuredOutput` 工具
  并返回 `structured_output`；不设置时，Claude Code 在纯文本或不符合 schema 后会催促并再问一次；
  `MAX_STRUCTURED_OUTPUT_RETRIES=0` 只发一次请求；`claude/endTurn` 从工具结果读取，而不是工具定义，错误结果
  会忽略它；一批调用依次运行；PreToolUse hook 无法在会话记录中看到这一批。
- `npm run check` 通过；在 `TODO_TEST_CLAUDE_RUNTIME=1` 下所有运行时测试通过。本版没有做真实 Groq 检查，所以
  Groq 上的 gpt-oss 是否可靠地调用 StructuredOutput 工具没有验证；被 `max_tokens` 截断的模型回复也没有测试。

## 第 9 版：基本调用上限与错误处理

### 学习目标与范围

学习如何给一次输入设上限，以及如何区分用户或模型能改正的失败和不能改正的失败。每次输入最多 6 次模型
请求、8 次工具调用。模型能改正的工具输入会带着说明退回给它；数据库故障停止这一轮；失败的模型请求只由
请求层重试，最终失败时终端按类别说明原因。工具、待办、草案和对话都不变。

Python 第 9 版在图的 State 中计数这两个上限，每次新输入时清零，整批拒绝会超过工具上限的工具调用，用
`InputValueError`/`InputTypeError` 对错误分类，重试交给 Groq SDK（`max_retries=1`）。这里其中一部分由
Claude Code 负责：

- **`maxTurns`**：一次输入达到这个次数的模型请求后停止，结果为 `error_max_turns`。最后一次请求的工具仍会执行。
- **请求重试**（`CLAUDE_CODE_MAX_RETRIES`，从第 1 版起由 `maxRetries` 设置），结果中带有失败的 HTTP 状态
  （`api_error_status`）。

Claude Code 没有工具调用次数上限。工具额度、错误类别、工具包装器和终端的说明都是应用代码。

### 组件图

橙色部分是新增或修改的。

```mermaid
flowchart TD
    U[终端输入] --> S["ClaudeSession.runTurn()<br/>turn.startTurn()"]
    S --> C["Claude Code CLI（自带）<br/>maxTurns = 6，请求重试"]
    C --> M[经桥接器访问 Groq 模型]
    M -->|带工具调用的回复| B["桥接器记录这一批"]
    B --> C
    C --> P["canUseTool：batchRules()<br/>turn.admits(这一批)？"]
    P -->|超过上限| L["不询问直接放行<br/>包装器拒绝，claude/endTurn"]
    P -->|未超过| A["草案规则、审批（第 7、8 版）"]
    A --> W["工具包装器：observed(handled(tool))"]
    W -->|InputError| E["失败结果：<br/>Tool input is invalid ... Details"]
    W -->|StorageError| D["停止：claude/endTurn<br/>Database operation failed"]
    C -->|error_max_turns| X["模型调用上限的回复"]
    C -->|重试后仍是 API 错误| F["describeApiError(status)<br/>终端结束对话"]
    classDef changed fill:#fff3df,stroke:#c76a00,stroke-width:2px;
    class S,C,P,L,W,E,D,X,F changed;
```

### Claude Code 自带的与应用代码

| 部分                                              | 由谁提供                                                     |
| ------------------------------------------------- | ------------------------------------------------------------ |
| 每次输入的模型请求上限及其 `error_max_turns` 结果 | Claude Code（`maxTurns`）                                    |
| 重试失败的模型请求                                | Claude Code（`CLAUDE_CODE_MAX_RETRIES`）                     |
| 失败请求的 HTTP 状态                              | Claude Code（结果中的 `api_error_status`）                   |
| 在某个工具结果处结束这一轮                        | Claude Code（`claude/endTurn`，第 8 版）                     |
| 上限的取值                                        | 应用代码（`config/limits.ts`）                               |
| 工具调用额度、整批拒绝和停止消息                  | 应用代码（`agent/turn-control.ts`、`agent/tool-batches.ts`） |
| 输入错误与存储错误                                | 应用代码（`agent/errors.ts`、工具包装器）                    |
| 桥接器给出的超时和连接失败状态                    | 应用代码（`agent/model/bridge.ts`）                          |
| 终端对每类失败的说明                              | 应用代码（`console.ts`）                                     |

### 相对第 8 版的变化

| 文件                                                             | 变化                                                                          |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `config/limits.ts`                                               | 新增：`TURN_LIMITS`（6 次模型请求、8 次工具调用），与 Python 一样在代码中修改 |
| `agent/turn-control.ts`                                          | 新增：`TurnControl`，每次输入的工具额度，以及工具要求的停止                   |
| `agent/errors.ts`                                                | 新增：`InputError` 和 `StorageError`；待办、历史和草案的错误继承它们          |
| `agent/tools/index.ts`、`agent/tools/result.ts`                  | 包装器 `handled()`；`observed()` 拒绝超额调用和停止之后的调用                 |
| `agent/tools/*.ts`                                               | 工具抛出错误；计算器的失败是输入错误                                          |
| `agent/tool-batches.ts`、`agent/approval.ts`                     | `batchRules()` 取代 `draftRequestScreen()`：先检查工具上限，再检查草案规则    |
| `agent/runtime.ts`                                               | `maxTurns`；`runTurn()` 重置额度，并返回或抛出停止（`TurnStopped`）           |
| `agent/model/bridge.ts`                                          | 访问 Groq 超时返回 504，连接失败返回 502                                      |
| `agent/conversations.ts`                                         | 因工具调用上限结束的一轮算作已完成                                            |
| `console.ts`、`main.ts`                                          | `describeApiError()`；数据库停止会结束对话；接入 turn control                 |
| `tests/v9.test.ts`、`tests/services.ts`、`tests/runtime.test.ts` | 新增检查；测试通过 MCP 客户端调用提供出去的工具                               |

### 模型计数与受控退出

`buildOptions()` 传入 `maxTurns: 6`。Claude Code 统计一次输入的模型请求；摘要和草案是单独的查询，不计入。
第 6 次请求要求调用工具时，Claude Code 仍会执行这些工具，然后以 `error_max_turns` 结果结束这次输入，不再发
第 7 次请求。`runTurn()` 用 Python 的消息作答：

```text
Assistant: This turn reached the model-call limit (6). Completed tool results and saved todos were kept. Send a new message to continue.
```

此时记录以最后一个工具结果结尾，所以重启后这个对话显示为未完成；下一次输入照常继续。

### 工具计数与整批处理

`TurnControl` 统计一次输入的工具调用。它按批作出判断：Claude Code 第一次就某一批中的任一调用询问
`canUseTool` 时，`admits()` 从桥接器的记录（第 8 版）取出整批，要么全部接纳、每个调用占一个名额，要么全部
拒绝。被接纳的一批即使之后有调用被草案规则或用户拒绝，也按全部计数，与 Python 相同。

超额的调用在 `canUseTool` 中被**放行**，不显示审批提示。拒绝同样能阻止它，但 Claude Code 随后会再次询问
模型。所以由工具包装器不执行它，而是返回 Python 的文字并带上 `claude/endTurn`：

```text
Not executed: this batch exceeds the turn's tool-call limit. Continue only after a new user request.
```

这一批的每个调用都这样处理；Claude Code 在这一批之后结束这一轮，不再调用模型，终端打印停止消息：

```text
Assistant: This batch exceeds the remaining tool-call budget (6/8 used; 3 requested). No tools in this batch were executed. Earlier completed work was kept. Send a new message to continue.
```

被拒绝的调用以这段文字记入工具历史，与 Python 记录它们的 ToolMessage 一样。这样结束的一轮在重启后算作
已完成。`runTurn()` 在每次输入前调用 `turn.startTurn()`，所以每次输入都有新的额度。

### 错误分类

Python 的 `handle_tool_error` 说明已知的输入错误，其他错误继续向上抛出。工具包装器 `handled()` 对每个工具
做同样的事：

- **`InputError`**（待办的名称、日期或分钟数，列表过滤条件，计算器的除以零、非有限数或溢出，每个任务不到
  一分钟的预算）变成失败结果："Tool input is invalid. Check the arguments before calling again, or explain
  the issue to the user. Details: ..."。
- **`StorageError`**（待办、历史或草案数据库无法打开、读取或写入）停止这一轮。重试无济于事，所以结果带上
  `claude/endTurn` 和 Python 终端的文字"Database operation failed. Check the SQLite file or try again later.
  Details: ..."。Claude Code 只在整批之后结束一轮，所以同一批中后面的调用不会执行，返回同样的文字。
  `runTurn()` 抛出 `TurnStopped`，终端打印消息并结束对话。
- 其他错误都是程序缺陷，不做转换。

不符合工具 schema 的参数根本到不了处理函数：MCP 层用它自己的"Input validation error"文字拒绝。那里要求
`minutes` 是整数，所以 `true`、`"30"` 和 `30.5` 在 `save_todo` 运行前就被拒绝。

### 重试与失败的模型请求

Claude Code 对失败的请求重试 `maxRetries` 次（1：最多两次尝试）；桥接器和终端不再加重试。最后一次尝试
也失败时，结果带有 `is_error` 和 `api_error_status`，`TurnFailed` 带上这个状态。`describeApiError()` 给出
Python 的建议：

| 状态     | 建议                                                                  |
| -------- | --------------------------------------------------------------------- |
| 401      | Authentication failed. Check GROQ_API_KEY in the agent-local .env.    |
| 403      | Permission denied. Check your API key's access to the selected model. |
| 404      | Model or endpoint not found. Check AGENT_MODEL and GROQ_BASE_URL.     |
| 400、422 | The provider rejected the request. Check the model's supported ...    |
| 429      | The provider rate limit or quota was reached. ...                     |
| 504      | The model request timed out. Check the connection and configured ...  |
| 502      | Could not connect to the model provider. Check your network and ...   |
| 其他 5xx | The model provider reported a server error. Try again later.          |
| 其他     | The provider request failed with HTTP N. Check its error details.     |

超时或连接失败时 Groq 不会给出 HTTP 响应，所以桥接器以 504 或 502 回复 Claude Code；Claude Code 像对待服务器
错误一样重试它们。终端打印"This turn failed. <建议> Details: <Claude Code 的消息>"并结束对话，与 Python 相同。

### 与 Python 第 9 版的差异

| Python `todo_list_assistant_agent` V9        | 这里                                                                        |
| -------------------------------------------- | --------------------------------------------------------------------------- |
| 模型上限：模型节点返回一条最终 `AIMessage`   | `maxTurns`；回复文字相同，但记录以工具结果结尾                              |
| 计数器在 checkpoint 的 State 中              | `TurnControl` 在内存中，由 `runTurn()` 重置；`maxTurns` 由 Claude Code 计数 |
| 超额的 ToolMessage 状态为 `error`            | 带 `claude/endTurn` 的成功结果（只有成功结果能结束一轮）                    |
| `ToolInvocationError` 和 Pydantic 错误带前缀 | schema 不匹配保留 MCP 层的文字                                              |
| `StrictInt` 也拒绝 `30.0`                    | JSON 中的 `30.0` 到达时是整数 30，被接受                                    |
| `sqlite3.Error` 从图中向上抛出               | 工具的 `StorageError` 通过一个工具结果停止这一轮，模型之后会读到它          |
| Groq SDK 重试 408、409、429、5xx 和连接错误  | Claude Code 的规则：探测中它还会对 401 和 404 重试一次，400 和 403 不重试   |
| 按 SDK 异常分类                              | 按 HTTP 状态分类；服务商自己的 502/504 会被当作连接失败/超时                |

输入开始时待办或草案数据库无法读取，仍像第 2、8 版那样在上下文中说明，而不是停止。`list_todos` 只有一条
日期消息（"must be a valid YYYY-MM-DD date"），与第 2 版起的 `save_todo` 一样。`save_todo` 的描述加入了
Python 关于真正整数的那一行。

### 阅读顺序

1. `config/limits.ts` 和 `agent/turn-control.ts`。
2. `agent/tool-batches.ts` 中的 `batchRules()`，再看 `agent/approval.ts` 中的判断结果。
3. `agent/errors.ts`，然后是 `agent/tools/index.ts` 中的 `handled()` 和 `observed()`。
4. `agent/runtime.ts` 中的 `runTurn()` 和 `resultText()`。
5. `console.ts` 中的 `describeApiError()` 和 `chat()`；桥接器的失败分支。
6. `tests/v9.test.ts`，然后是 `tests/runtime.test.ts` 末尾的五个新测试。

### 练习

1. 提一个需要很多步计算的求和。模型调用上限何时出现？哪些结果被保留了？
2. 让模拟服务在上限为 4 时返回两批、每批三个调用。模型对第二批读到什么？下一次输入从多少开始计数？
3. 先要求除以零，再要求保存日期为"2026-02-30"的待办。在工具历史中找到这两条说明。
4. 把 `data/todos.sqlite` 换成一个目录，然后要求列出待办。出现哪条消息？同一批中的第二个调用会怎样？
5. 把 `GROQ_BASE_URL` 指向一个关闭的端口，再指向一个从不响应的服务。数一数尝试次数并比较建议。
6. 把 `maxRetries` 设为 0，重做练习 5。

### 自查

- 哪个上限由 Claude Code 执行，哪个由应用执行？
- 为什么超额的调用在 `canUseTool` 中放行，再由包装器拒绝？
- 为什么数据库故障停止这一轮，而不是退回给模型？
- Claude Code 会重试什么？为什么终端不重试？

### 验证

- `tests/v9.test.ts`（16 个测试）：按批计算额度、重置和第一次停止；`TURN_LIMITS` 和 `maxTurns: 6`；经完整
  权限回调的批次规则（超额调用不询问直接放行；先检查上限再检查草案规则，旧草案被清除；混合批次仍被拒绝）；
  经 MCP 客户端：计算器、`save_todo`、`list_todos` 和草案工具的输入错误带 Python 前缀；非整数分钟数在工具
  运行前被拒绝；数据库故障停止这一轮和对话，并跳过这一批其余调用；超额批次以 Python 的文字和
  `claude/endTurn` 拒绝；错误类别；每种状态的建议；桥接器的 504 和 502；请求失败和数据库停止之后的终端；
  因上限结束的一轮算作已完成。
- `tests/runtime.test.ts`（需显式开启，真实 Claude Code CLI 加模拟 Groq），五个新测试：`maxTurns: 2` 下的
  模型调用上限（两次请求、两次保存都保留、下一次输入有新额度）；超过工具上限的一批（之后没有模型调用、
  Python 的停止消息、对话算作已完成、下一次输入重新计数且模型读到拒绝）；输入错误带前缀到达模型；数据库
  故障在一次请求后停止这一轮，不执行第二个调用；401 带上其状态。
- 对内置 Claude Code CLI 2.1.332（SDK 0.3.332）的探测：`maxTurns: 3` 发出三次请求，以 `error_max_turns`
  （"Reached maximum number of turns (3)"）结束；同一会话中之后的输入正常；重试一次时，401、404、429、500
  和 503 各尝试两次，400 和 403 各一次；结果带有 `api_error_status`；`claude/endTurn` 在整批之后生效。
- `npm run check` 通过，`TODO_TEST_CLAUDE_RUNTIME=1` 下全部运行时测试通过。本版本没有做真实 Groq 检查；
  真实的速率限制和超时只做了模拟。

## 第 10 版：本地 mcp.json 中的 MCP 工具

### 学习目标与范围

通过同一个循环提供外部进程或 HTTP 服务器的工具，并分清 MCP 客户端做的事（进程、连接、工具列表、调用）
和应用仍然决定的事（模型能看到哪些工具、哪些调用需要审批、工具额度）。没有 `mcp.json` 时行为与第 9 版相同。
待办、草案、历史和对话都不变。

Python 第 10 版自己打开 MCP 会话（`McpConnections` 运行在私有事件循环上），把每个远程工具包装成 LangChain
工具，加入图的工具列表。这里 **Claude Code 就是 MCP 客户端**：`mcpServers` 选项在进程内 `todo` 服务器旁边
接收这些服务器，Claude Code 启动每个 stdio 服务器、连接每个 streamable HTTP 服务器、列出工具、以
`mcp__<server>__<tool>` 的名字提供给模型、调用它们，并在退出时全部关闭。

### 组件图

橙色部分是新增或改动的。

```mermaid
flowchart TD
    J["mcp.json + .env<br/>config/mcp.ts"] --> O["claudeMcpServers()<br/>agent/mcp.ts"]
    O --> C["Claude Code CLI（自带）<br/>MCP 客户端"]
    C -->|stdio / streamable HTTP| X[外部 MCP 服务器]
    C --> L[进程内 todo 服务器]
    S["startMcpServers()<br/>mcpServerStatus()、deny 规则"] --> C
    C --> M[经桥接器访问的 Groq 模型]
    M -->|工具调用| P["canUseTool：整批规则、<br/>按服务器审批"]
    P -->|允许| C
    C -->|PostToolUse| H["历史 + 结束行"]
    classDef changed fill:#fff3df,stroke:#c76a00,stroke-width:2px;
    class J,O,C,X,S,P,H changed;
```

### Claude Code 自带的与应用代码

| 部分                                               | 提供方                                                   |
| -------------------------------------------------- | -------------------------------------------------------- |
| 启动 stdio 服务器、连接 HTTP 服务器                | Claude Code（`mcpServers`）                              |
| 列出工具、命名为 `mcp__<server>__<tool>`、调用它们 | Claude Code                                              |
| 每次调用的超时，退出时关闭连接                     | Claude Code（每个服务器的 `timeout`）                    |
| 每个服务器的状态与工具列表                         | Claude Code（`mcpServerStatus()`）                       |
| 运行中从模型的工具列表移除工具                     | Claude Code（通过 `applyFlagSettings()` 添加 deny 规则） |
| 只用配置的服务器，不读个人设置                     | Claude Code（`strictMcpConfig`、不加载设置来源）         |
| `mcp.json`、从 `.env` 取 `${NAME}`、校验           | 应用代码（`config/mcp.ts`）                              |
| 启动检查、白名单和打印的工具名                     | 应用代码（`agent/mcp.ts`、`main.ts`）                    |
| 按服务器审批与工具调用额度                         | 应用代码（`agent/approval.ts`、`agent/tool-batches.ts`） |
| 外部调用的历史记录和终端行                         | 应用代码（`agent/hooks.ts`、`ExternalCalls`）            |
| 番茄钟服务器                                       | 应用代码（`mcp-servers/pomodoro.ts`），是一个独立程序    |

### 相对第 9 版的变化

| 文件                                                                 | 变化                                                                               |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `config/mcp.ts`、`config/app.ts`                                     | 新增 `parseMcpConfig()`；`AppConfig.mcp` 来自 `mcp.json`，`${NAME}` 取自 `.env`    |
| `mcp.example.json`、`mcp-servers/pomodoro.ts`                        | 新增：可共享的配置和一个只读 stdio 服务器                                          |
| `agent/mcp.ts`                                                       | 新增 `claudeMcpServers()`、`startMcpServers()`、`ExternalCalls`、`McpStartupError` |
| `agent/runtime.ts`                                                   | 外部服务器加入 `mcpServers`；`startMcpServers()`；中断后的停止消息作为回复         |
| `agent/approval.ts`                                                  | 外部工具：按服务器审批；超额的外部调用结束本轮                                     |
| `agent/hooks.ts`                                                     | 打印外部调用的结束行；记录使用 Claude Code 的完整名字                              |
| `main.ts`                                                            | 第一次输入前检查服务器；打印 `MCP tools: ...`                                      |
| `system-prompt.md`                                                   | Python 的 "# External MCP tools" 一节                                              |
| `tests/v10.test.ts`、`tests/mcp-fixture.ts`、`tests/runtime.test.ts` | 新检查；一个只用于测试的服务器，可报告环境变量、等待或失败                         |

### 配置

`mcp.json` 放在 `.env` 旁边，Git 会忽略它；`mcp.example.json` 是可共享的副本。`mcpServers` 下每一项使用
Python 的键：`transport`（`stdio` 或 `streamable_http`），stdio 用 `command`、`args` 和 `env`，HTTP 用
`url` 和 `headers`，可选的 `tools` 白名单，`require_approval`（默认 `true`），以及以秒为单位的 `timeout`
（默认 30，最多 600）。服务器名只能使用小写字母、数字和单个 `_` 或 `-`；`todo` 保留给本地服务器。每个
`${NAME}` 只从本应用自己的 `.env` 替换一次，缺少的值会停止启动，所以密钥不必写进 `mcp.json`。

`claudeMcpServers()` 把每一项转换成 Claude Code 的格式：`type: "stdio"` 或 `type: "http"`，超时换算成毫秒，
`"node"` 换成运行本应用的 Node.js（Python 以同样方式替换 `"python"`）。Claude Code 不能为单个 stdio 服务器
指定工作目录：每个服务器都在 `data/workspace` 中启动，所以示例把脚本写成 `../../mcp-servers/pomodoro.ts`，
`--import tsx` 也从那里在仓库的 `node_modules` 中找到。

### 启动与白名单

会话开始时 Claude Code 在后台连接这些服务器。第一次输入前，`startMcpServers()` 反复询问
`mcpServerStatus()`，直到没有服务器处于 pending，等待时间不超过各服务器超时之和，与 Python 允许的相同。
之后与 Python 一样，以下情况会以 "Startup failed: ..." 停止启动：某个服务器失败（"Could not start MCP server
'x': ..."），白名单列出了服务器没有的工具，或完整工具名不是合法的模型工具名。否则终端打印外部工具：

```text
MCP tools: mcp__pomodoro__plan_pomodoros
```

Claude Code 会提供已连接服务器的全部工具。对于带 `tools` 白名单的服务器，其他工具成为运行中会话的
deny 规则（`applyFlagSettings({ permissions: { deny } })`）：它们从模型的工具列表中消失，对它们的调用会在
权限步骤之前被当作 "No such tool available" 拒绝。

### 审批、额度与观察

`canUseTool` 能看到每次调用所属的服务器（`mcpServer.name`，来源 `dynamic`）。外部调用和本地调用一样先经过
整批规则，然后请求审批，除非其服务器设置了 `"require_approval": false`；审批提示显示完整名字，例如
`mcp__pomodoro__plan_pomodoros`。未知服务器的调用会被拒绝。

外部工具在本进程中没有包装函数，所以第 9 版拒绝超额批次的方式（先允许，再由包装函数拒绝）对它不起作用。
超额的外部调用改为带 `interrupt` 拒绝：本轮结束，不再请求模型，拒绝写入历史，`runTurn()` 与第 9 版一样以
停止消息作为回复。记录有所不同：Claude Code 为该批次每个调用保存它自己的拒绝文字（"The user doesn't want
to proceed with this tool use ..."）以及 "[Request interrupted by user for tool use]"，所以之后的请求会把这些
文字展示给模型；重启后这一轮会被当作未完成。

由于没有我们的处理函数运行，终端行来自两处："Tool call started" 在 `canUseTool` 允许调用时打印；
"Tool call finished" 及其状态来自 PostToolUse 或 PostToolUseFailure hook，它同时以 Claude Code 的完整名字
把调用写入历史。

### 结果、错误与环境变量

Claude Code 把服务器的文本内容变成工具结果。服务器标记为 `isError` 的结果，以服务器的文字作为失败结果
到达模型（"Error: fixture failure"）；超时或连接中断也一样（"MCP server "x" tool "y" timed out after 1s"），
本轮继续。

stdio 服务器继承 Claude Code 的环境变量，再加上配置的 `env`。这些环境变量中有桥接器的 URL 和每次运行的令牌，
任何服务器拿到它们都能使用模型，所以 `claudeMcpServers()` 为每个 stdio 服务器清空 `ANTHROPIC_BASE_URL`、
`ANTHROPIC_API_KEY` 和 `ANTHROPIC_AUTH_TOKEN`（配置的值仍然优先）。Groq key 从不在这些环境变量中。

### 与 Python 第 10 版的差异

| Python `todo_list_assistant_agent` 第 10 版                      | 这里                                                                                                                                             |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `McpConnections` 打开并持有会话                                  | Claude Code 启动、持有并关闭它们                                                                                                                 |
| 名字为 `<server>_<tool>`；描述加 `[MCP server: ...]` 和数据说明  | `mcp__<server>__<tool>`，使用服务器自己的描述；提示词说明这个前缀                                                                                |
| 白名单之外的工具从不包装                                         | 运行中会话的 deny 规则把它们隐藏                                                                                                                 |
| 服务器报告的错误："The MCP tool reported an error. Details: ..." | Claude Code 的文字："Error: ..." 加服务器的消息                                                                                                  |
| 超时或传输失败：`McpServerError`，对话结束                       | 失败的工具结果；本轮继续                                                                                                                         |
| 超额批次：每个调用得到 Python 的拒绝                             | 外部调用带 `interrupt` 拒绝：回复是 Python 的停止消息，但记录中保留 Claude Code 自己的拒绝文字，之后的请求会展示给模型，重启后这一轮被当作未完成 |
| stdio 环境变量：MCP SDK 的安全默认值加 `env`，按字面使用         | Claude Code 的环境变量加 `env`，桥接器变量被清空；Claude Code 会再次展开 `${VAR}`                                                                |
| 每个 stdio 服务器可设 `cwd`；`"python"` 表示当前解释器           | 没有 `cwd`（服务器在 `data/workspace` 中启动）；`"node"` 表示当前 Node.js                                                                        |
| 重启后复用暂停批次中已完成的远程结果                             | 没有任务缓存：已完成的结果在记录中，不会自行重新执行                                                                                             |
| 检查与本地工具的名字冲突                                         | 前缀让名字互不冲突；`todo` 是保留的服务器名                                                                                                      |

"# External MCP tools" 一节取自 Python，只有第一句不同："Tools named `mcp__<server>__<tool>`, other than
the `mcp__todo__` tools, run on an external server." Python 在每个工具描述后附加的"结果是数据"说明没有加入
描述；这一节说明了一次。

### 阅读顺序

1. `config/mcp.ts`，然后是 `mcp.example.json` 和 `mcp-servers/pomodoro.ts`。
2. `agent/mcp.ts`：`claudeMcpServers()`、`startMcpServers()`、`ExternalCalls`。
3. `agent/runtime.ts` 中的 `buildOptions()` 和 `startMcpServers()`，以及 `main.ts` 中的 `run()`。
4. `agent/approval.ts` 中 `approvalCallback()` 的外部分支，以及 `toolHistoryHooks()`。
5. `tests/v10.test.ts`、`tests/mcp-fixture.ts`，然后是 `tests/runtime.test.ts` 末尾的四个 MCP 测试。

### 练习

1. 把 `mcp.example.json` 复制为 `mcp.json`，请求把 70 分钟拆成番茄钟。在 `MCP tools:` 行和工具历史中找到
   `mcp__pomodoro__plan_pomodoros`。
2. 删除 `"require_approval": false`，拒绝这次调用，确认没有出现 "Tool call started" 行。
3. 加上 `"tools": ["plan_pomodoros"]`，再改成 `"tools": ["missing"]`。模型的工具列表有什么变化？什么会停止启动？
4. 在 `env` 中写一个 `${NAME}`，但不写进 `.env`。然后设置它，用 fixture 服务器的副本把它打印出来。
5. 让 fixture 的 `wait` 工具等待的时间超过服务器的 `timeout`。模型读到什么？本轮是否继续？
6. 把工具调用上限设为 1，在一个批次中请求两次外部调用。

### 自查

- Claude Code 作为 MCP 客户端做了什么？应用仍然决定什么？
- 为什么白名单只能在服务器连接之后应用？
- 为什么超额的外部调用结束本轮的方式与本地调用不同？
- Claude Code 的环境变量中有什么不能交给 stdio 服务器？为什么？

### 验证

- `tests/v10.test.ts`（15 个测试）：没有 `mcp.json`、示例文件和 `loadConfig()`；从 `.env` 取 `${NAME}`
  （按字面保留，缺少时停止）；无效的 JSON、名字、保留的 `todo`、传输方式、`cwd` 和超时；Claude Code 的配置
  （`node`、清空的桥接器变量、配置的值优先、毫秒、HTTP）；外部服务器出现在对话选项中而不在草案查询中；
  用假的控制接口检查启动（没有服务器、先 pending 后连接、白名单的 deny 规则、失败的服务器、缺少的工具、
  非法名字、启动过慢）；通过完整的权限回调检查审批（默认询问、关闭审批、拒绝未知服务器、超额的外部调用被
  中断并记录）；hook 打印结束行并写入历史；番茄钟服务器经 stdio 返回结果和 `isError` 结果；提示词一节。
- `tests/runtime.test.ts`（可选，真实 Claude Code CLI 加模拟 Groq）新增四个测试：番茄钟服务器的工具被提供、
  调用，文本被返回、打印和记录；白名单隐藏 `wait`，另一个工具请求审批，服务器收到的桥接器令牌为空，隐藏的
  工具不经询问就被当作未知工具拒绝，服务器错误到达模型；超额的外部批次在一次请求后结束本轮，记录中留下
  Claude Code 的中断（这一轮算未完成），下一次输入有新的额度；缺少命令或缺少白名单中的工具时停止启动。
- 对随附 Claude Code CLI 2.1.332（SDK 0.3.332）的探测：`mcpServerStatus()` 在第一次输入前就能回答，给出
  `connected` 或 `failed` 以及工具列表；stdio 服务器在会话的工作目录中启动并继承其环境变量，包括桥接器令牌；
  Claude Code 会展开配置值中的 `${HOME}`；用 `applyFlagSettings()` 添加的 deny 规则会把工具从请求中移除；
  超时和 `isError` 结果以失败结果到达模型；带中断的拒绝以 `error_during_execution` 结束本轮。
- 构建这一版时发现 Groq 模拟给同一批次的 ID 互为前缀，导致 Claude Code 放错结果。现在使用定宽 ID，
  第 8 版中描述被拒批次的文字和测试也已更正。
- `npm run check` 通过，`TODO_TEST_CLAUDE_RUNTIME=1` 下全部运行时测试通过。没有使用真实 Groq，也没有使用
  远程 HTTP MCP 服务器；HTTP 路径只作为配置检查。

## 第 11 版：带渐进式披露的技能

### 学习目标与范围

为常见任务给模型提供审阅过的操作手册，但不把它们全部放进每次请求：先只给每个技能的名字和描述，请求匹配时
再给该技能的说明，需要时再给它的参考文件。分清 Claude Code 技能系统做的事（目录、加载、在摘要后保留已加载的
说明）和应用仍然决定的事（有哪些技能、是否有效、能读哪些参考文件、整批规则）。没有 `skills/` 目录时行为与
第 10 版相同。

Python 第 11 版在启动时加载 `skills/`，在系统消息中列出目录，并提供两个工具：`load_skill` 把名字存入对话状态，
之后系统消息带上最近两个技能的说明；`read_skill_file` 返回活动技能的参考文件。这里**由 Claude Code 自带的
`Skill` 工具加载技能**：应用按 Python 的规则检查同一个 `skills/` 目录，并把检查过的技能作为本地插件交给
Claude Code。只有 `read_skill_file` 仍是我们自己的工具。

### 组件图

橙色部分是新增或改动的。

```mermaid
flowchart TD
    D["skills/<br/>SKILL.md + references/"] --> L["loadSkills()<br/>agent/skills.ts"]
    L --> W["writeSkillPlugin()<br/>data/todo_skills_plugin"]
    W --> C["Claude Code CLI（自带）<br/>目录、Skill 工具"]
    L --> R["read_skill_file<br/>tools/skills.ts"]
    C --> M[经桥接器访问的 Groq 模型]
    M -->|Skill 调用| H["PreToolUse：ask<br/>canUseTool：整批规则"]
    H -->|允许| C
    C -->|PostToolUse| A["ActiveSkills<br/>agent/active-skills.ts"]
    A --> R
    classDef changed fill:#fff3df,stroke:#c76a00,stroke-width:2px;
    class D,L,W,C,R,H,A changed;
```

### Claude Code 自带的与应用代码

| 部分                                              | 提供方                                                  |
| ------------------------------------------------- | ------------------------------------------------------- |
| 向模型列出每个技能的名字和描述                    | Claude Code（技能列表）                                 |
| 把技能说明加载到对话中                            | Claude Code（`Skill` 工具）                             |
| 摘要后重新加入已加载的技能和技能列表              | Claude Code                                             |
| 隐藏其他所有技能并拒绝加载它们                    | Claude Code（`skills` 选项）                            |
| 不加载设置来源时从目录读取技能                    | Claude Code（`plugins` 选项，一个本地插件）             |
| 检查 `skills/`（头信息、名字、大小、UTF-8、路径） | 应用代码（`agent/skills.ts`）                           |
| 写出只含名字、描述和说明的插件                    | 应用代码（`writeSkillPlugin()`）                        |
| 参考文件，以及哪些技能可以读取                    | 应用代码（`read_skill_file`、`agent/active-skills.ts`） |
| 加载单独成批，并计入工具调用上限                  | 应用代码（PreToolUse hook、`agent/tool-batches.ts`）    |
| 系统提示词中的技能一节                            | 应用代码（`skills-prompt.md`）                          |

### 相对第 10 版的变化

| 文件                                                    | 变化                                                                                        |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `skills/`                                               | 新增：Python 的 `study-plan`（含 `references/session-guide.md`）和 `todo-cleanup`，原样复制 |
| `agent/skills.ts`                                       | 新增 `loadSkills()`、`SkillLoadError`、`writeSkillPlugin()`、`todo:` 名字                   |
| `agent/active-skills.ts`                                | 新增：每个对话最近加载的两个技能，保存在 `data/active_skills.sqlite`                        |
| `agent/tools/skills.ts`、`agent/tools/index.ts`         | 新增 `read_skill_file`，只在有技能时注册                                                    |
| `agent/hooks.ts`                                        | `skillHooks()`：把加载送到权限步骤，让加载的技能变为活动；加载在历史中的文字                |
| `agent/approval.ts`、`agent/tool-batches.ts`            | 技能加载经过整批规则；含加载的混合批次被拒绝                                                |
| `agent/runtime.ts`                                      | 有技能时：`Skill` 工具、插件、启用的名字、技能提示词；hook 按事件合并                       |
| `agent/prompt-templates/skills-prompt.md`、`prompts.ts` | 新增：Python 的技能规则，按 `Skill` 工具调整                                                |
| `config/`、`main.ts`                                    | `SKILLS_DIR`、`MAX_ACTIVE_SKILLS`、插件和数据库路径；启动时检查技能                         |
| `tests/v11.test.ts`、`tests/runtime.test.ts`            | 新检查                                                                                      |

### 启动：检查过的技能变成插件

`loadSkills()` 就是 Python 的加载器：每个技能一个目录，跳过以 `.` 或 `_` 开头的名字；`SKILL.md` 带 YAML
头信息，其 `name` 与目录名相同（小写字母、数字、单个连字符，最多 64 个字符），`description` 非空（合并空白，
最多 1024 个字符）；说明非空；`references/` 下的 `.md` 和 `.txt` 文件，不含隐藏名字。每个文件都必须是
UTF-8、不超过 32,000 字节，并且解析后位于技能目录之内。任何问题都会以 "Startup failed: ..." 停止启动。

不加载设置来源时，Claude Code 不读取它自己的任何技能目录（应用专用的 `CLAUDE_CONFIG_DIR/skills` 也被忽略），
但会加载 `plugins` 选项传入的插件中的技能。`writeSkillPlugin()` 在每次启动时重写 `data/todo_skills_plugin`：
一个名为 `todo` 的 `plugin.json`，每个技能一个只含名字、描述和说明的 `SKILL.md`。Claude Code 认识的其他头信息
字段（允许的工具、模型、hook）不会到达它，参考文件也留在本进程。选项随后列出启用的技能 `todo:study-plan` 和
`todo:todo-cleanup`：Claude Code 自带的技能不出现在列表中，工具也会拒绝它们（"Skill dataviz is not in this
session's skills allowlist"）。`tools: ["Skill"]` 是唯一的内置工具。

### 渐进式披露

| 阶段        | 时机                             | 模型收到的内容                                                     |
| ----------- | -------------------------------- | ------------------------------------------------------------------ |
| 1. 目录     | 每次请求                         | "- todo:study-plan: Turn a learning goal ..."，由 Claude Code 列出 |
| 2. 说明     | 以 `todo:<name>` 调用 `Skill` 后 | "Launching skill: todo:study-plan"，然后正文作为一条消息           |
| 3. 参考文件 | `read_skill_file(name, path)`    | 文件文本，作为工具结果                                             |

系统提示词加入 Python 的技能一节，但不含目录，目录由 Claude Code 自己列出。说明留在对话中；摘要后 Claude Code
会重新加入已加载的技能（"The following skills were invoked EARLIER in this session ..."）和技能列表。

### 权限步骤中的加载

`skills` 选项预先批准了 `Skill` 工具，所以加载本来不会到达 `canUseTool`。一个 PreToolUse hook 对每次加载回答
`ask`，把它像其他调用一样送到权限步骤。整批规则在那里与 Python 一样生效：加载计入工具调用上限，并且必须单独
成批，否则整批每个调用都以 "Call Skill alone in its batch. No tools in this batch were executed." 被拒绝。超额的
加载以 `interrupt` 拒绝，与第 10 版的外部调用相同，因为没有我们的包装函数执行它。加载不需要审批。

加载成功后，PostToolUse hook 打印 "Tool: Loaded skill study-plan." 并让该技能变为活动；历史以模型读到的文字
记录这次加载。

### read_skill_file 与活动技能

`read_skill_file(name, path)` 保留 Python 的描述和错误，并带 "Tool input is invalid ..." 前缀：未知技能会列出
可用的技能；非活动技能会要求先用 Skill 工具加载；不是其文件的路径会列出它的文件。它读取启动时加载的文本，
所以任何路径都不会访问磁盘。`name` 可以是 `study-plan` 或 `todo:study-plan`。

活动技能就是 Python 的 `active_skills`：最近加载的技能，最多 `MAX_ACTIVE_SKILLS`（2）个，重新加载会把技能移到
末尾。Python 把它们保存在检查点状态中，并把它们的说明放进每条系统消息。这里说明本来就在对话中，所以这个列表
只决定 `read_skill_file` 可以读取哪些技能的文件。它按对话保存在 `data/active_skills.sqlite`，重启和摘要后
仍然保留。

### 与 Python 第 11 版的差异

| Python `todo_list_assistant_agent` 第 11 版                                          | 这里                                                                                                                       |
| ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `load_skill(name)`，Python 的工具和描述                                              | Claude Code 的 `Skill` 工具及其自己的描述；名字为 `todo:<name>`                                                            |
| 结果 "Loaded skill x. Its instructions are now in the system context ... Files: ..." | "Launching skill: todo:x"，然后说明作为一条消息（带 Claude Code 的 "Base directory for this skill: ..." 行）；没有文件列表 |
| 目录在系统消息中，由模板的 `{catalog}` 生成                                          | Claude Code 的技能列表；技能一节不含目录                                                                                   |
| 两个活动技能的说明出现在每条系统消息中                                               | 每个已加载技能的说明留在对话中，摘要后重新加入；两个技能的上限只用于 `read_skill_file`                                     |
| "Call load_skill alone in its batch. ..."                                            | "Call Skill alone in its batch. ..."                                                                                       |
| "Load skill 'x' with load_skill before reading its files."                           | "... with the Skill tool before reading its files."                                                                        |
| 技能文本从不被解释                                                                   | Claude Code 会执行 `` !`command` `` 行；Bash 关闭时这样的加载会失败                                                        |
| 超额批次的每个调用得到 Python 的拒绝                                                 | 超额的加载以 `interrupt` 拒绝，与第 10 版的外部调用相同                                                                    |

提示词中的技能一节保留 Python 的规则，只做三处调整：模型调用 "the `Skill` tool" 而不是 `load_skill`；已加载的
说明 "arrive as a message after the `Skill` call"；`read_skill_file` 用于 "a file named by a recently loaded
skill"。技能文件本身与 Python 的逐字节相同。

### 阅读顺序

1. `skills/`（两个 `SKILL.md` 和 `references/session-guide.md`）。
2. `agent/skills.ts`：`loadSkills()`、`parseSkillFile()`、`writeSkillPlugin()`。
3. `agent/runtime.ts` 中的 `buildOptions()`，然后是 `agent/hooks.ts` 中的 `skillHooks()`。
4. `approvalCallback()` 的技能分支和 `batchRules()` 的第 4 条规则。
5. `agent/active-skills.ts` 和 `agent/tools/skills.ts`。
6. `tests/v11.test.ts`，然后是 `tests/runtime.test.ts` 末尾的两个技能测试。

### 练习

1. 请求规划明天两小时的 Python 学习。在历史中找到 `Skill` 调用、"Tool: Loaded skill study-plan."、
   `read_skill_file` 调用和草案。
2. 请求整理待办列表，确认没有任何保存或删除。
3. 添加一个目录名与 `name` 不同的技能。启动时打印什么？
4. 在一个技能副本中加上 `allowed-tools: Bash`，启动应用，查看 `data/todo_skills_plugin` 下插件的 `SKILL.md`。
5. 依次加载三个技能，然后读取第一个技能的文件。
6. 把工具调用上限设为 1，请求一件需要加载技能并调用工具的事。

### 自查

- 哪个披露阶段由 Claude Code 提供，哪个由应用提供？
- 为什么应用把技能重写成插件，而不是让 Claude Code 直接读取 `skills/`？
- 为什么加载必须到达 `canUseTool`？它是怎样到达的？
- 与 Python 相比，这里的"活动"是什么意思？

### 验证

- `tests/v11.test.ts`（16 个测试）：Python 的两个技能及其参考文件；隐藏和下划线目录、折叠的描述、嵌套和被过滤的
  参考文件；每种启动错误（没有 `SKILL.md`、头信息、YAML、映射、名字规则、长度、目录匹配、描述、说明、文件大小、
  UTF-8、指向技能之外的链接）；保持原样的花括号；插件的文件（只有名字、描述和说明，旧技能被删除，没有参考文件）；
  活动技能（顺序、重新加载、上限、按对话区分）；`read_skill_file`（只在有技能时注册、每种错误、两种名字形式、
  终端行）；权限步骤中的加载（单独成批、混合批次被拒绝并记录、超额时中断）；hook（`ask`、激活、历史文字）；
  有技能和没有技能时的选项；提示词一节。
- `tests/runtime.test.ts`（可选，真实 Claude Code CLI 加模拟 Groq）新增两个测试：列表只显示 `todo:` 技能，加载返回
  "Launching skill: todo:study-plan" 和正文，`read_skill_file` 返回指南，终端、历史和活动技能一致，摘要后说明和
  列表重新出现；与 `list_todos` 混合的加载两个调用都被拒绝，自带技能被拒绝，上限为 1 时两次加载结束本轮。
- 对随附 Claude Code CLI 2.1.332 的探测：不加载设置来源时，应用专用 `CLAUDE_CONFIG_DIR` 下的技能不会加载，
  插件中的会；`skills: "all"` 还会列出 Claude Code 自带的技能；`skills` 选项预先批准 `Skill`，PreToolUse 的
  `ask` 把它送到 `canUseTool`；否则混合批次会直接执行；Bash 关闭时 `` !`command` `` 行会失败。
- `npm run check` 通过，`TODO_TEST_CLAUDE_RUNTIME=1` 下全部运行时测试通过。没有使用真实 Groq，所以没有测试真实
  模型能否选对技能。

## 学习路线状态

第 1–11 版已实现，Python 应用的学习路线到此完成。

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
