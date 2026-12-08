# 待办助手 — Claude Agent SDK（TypeScript）

[English](README.md) | 简体中文

用 Claude Agent SDK 和 Groq 模型重新实现 Python `todo_list_assistant_agent` 的功能，按学习版本逐步
搭建。**当前版本：V11**：带时间工具、计算器、保存在 SQLite 中的待办、启动时可选择的已保存对话、对较早轮次的滚动摘要、每个对话的工具调用历史、删除前人工审批、为指定任务建议时长、经过检查但不保存的草案、每次输入的调用上限和分类错误、本地 `mcp.json` 中列出的外部 MCP 服务器工具，以及只在请求匹配时才由模型加载的技能的终端对话。每个版本的内容，以及其中哪些部分由 Claude
Code 自带，见 [docs/VERSIONS.zh-CN.md](docs/VERSIONS.zh-CN.md)。

| 工具                  | 用途                                               |
| --------------------- | -------------------------------------------------- |
| `get_current_time`    | 读取本机本地日期和时间                             |
| `calculate`           | 加、减、乘、除两个数                               |
| `save_todo`           | 新增待办，或更新同一名称和日期的预计时长           |
| `delete_todo`         | 经你批准后，删除指定名称和日期的待办               |
| `list_todos`          | 显示已保存的待办，可按准确名称和/或日期筛选        |
| `generate_todo_draft` | 在总时间预算内，为同一天的指定任务建议时长，不保存 |
| `get_tool_history`    | 读取本对话最近的工具调用（最新十条）               |
| `Skill`               | Claude Code 自带的工具：把列出的技能说明加载到对话 |
| `read_skill_file`     | 读取最近加载的技能附带的参考文件                   |

待办恰好有三个字段：`project`（待办名称，不能为空）、`minutes`（预计时长，1 到 1440 的整数）和 `date`
（计划日期，`YYYY-MM-DD`）。没有完成状态字段。待办保存在 SQLite 数据库 `data/todos.sqlite`（表 `todos`，
同一名称同一天只有一条），重启后仍在，所有对话共用。每个操作都在事务中使用自己的连接。V5 之前版本的学习计划
和对话不会被读取。

## 工作方式

Claude Agent SDK 以子进程方式启动随包附带的 Claude Code CLI。Claude Code 负责运行 Agent 循环并保存
对话历史；本应用提供系统提示词，通过进程内 MCP 服务器提供工具，并读取每一轮的回复。

对话就是 Claude Code 自己的会话记录。启动时菜单列出本应用已保存的对话（最近使用的在前）：输入编号继续某个
对话，输入 `0` 为新对话命名，或输入 `exit` 退出。每个对话有自己的历史，所有对话共用待办。菜单直接读取
会话记录文件，不需要 API key。如果某个对话的最后一轮失败了，失败前保存的消息（比如已完成的保存）会保留，
下一次输入从那里接着进行。

长对话会被摘要。在一条输入之前，如果自上次摘要以来的对话估算达到 `SUMMARY_TRIGGER_TOKENS` 个 token（默认
500），并且至少有三轮已完成，应用就发送 Claude Code 的 `/compact` 命令，并附上针对待办对话的规则。Claude Code
写出摘要并用它替换较早的消息；终端在回答之后打印一行 `Context:`。待办列表始终来自数据库，而不是摘要。

每次工具调用结束都会被记录：调用成功后 Claude Code 调用应用的 `PostToolUse` hook，失败后调用
`PostToolUseFailure`，应用把工具名、参数、结果文本和时间写入 `data/tool_history.sqlite`，每个对话只保留
最新十条。问"刚才运行了哪些工具？"时，模型用 `get_tool_history` 读取这些记录。记录与会话记录分开保存，
所以摘要和重启都不会删掉它们；查询本身不会被记录。

删除需要你批准。每次工具调用之前，Claude Code 都会询问应用的 `canUseTool` 回调；回调直接放行其他工具，
遇到 `delete_todo` 则显示工具、调用 ID 和参数，等待 `y`、`n` 或 `exit`。只有批准的调用才会执行。拒绝会以
"未执行"告诉模型，并记入工具历史；`exit`（或 Ctrl+C、Ctrl+D）拒绝这次调用、停止这一轮并结束对话。每次
实际执行的调用都会打印 `Tool call started` 和 `Tool call finished` 两行，带状态和耗时。

草案只做建议，从不保存。例如问"Propose Python and English on 2026-11-09 within 90 minutes"：模型用任务名、
日期和预算调用 `generate_todo_draft`，应用另外运行一次带 JSON Schema 输出格式的单次 Claude Code 查询。
Claude Code 按 schema 检查回复；应用再检查一遍，然后检查你的要求（每个任务恰好一次、日期、总预算）。有效的
草案直接作为回复打印，这一轮就此结束；失败会说明原因，不会重试。每个对话最新的有效草案保存在
`data/todo_drafts.sqlite`，重启和摘要后仍在，每次输入时与已保存的待办分开交给模型。保存草案需要另外提出，
模型用 `save_todo` 逐条执行。草案请求必须是这一步中唯一的工具调用；与其他调用混在一起时，它和其他调用都会
被拒绝，不会执行。

每次输入最多 6 次模型请求、8 次工具调用（`config/limits.ts`）。达到模型请求上限时，最后一次请求的工具执行完后
这一轮停止；一批工具调用如果会超过工具调用上限，就在任何审批提示之前整批拒绝。两种情况下回复都会说明发生了
什么，已完成的工作保留，下一次输入重新计数。模型可以改正的工具输入错误（例如除以零、无效日期）会以
"Tool input is invalid ..."返回给模型；数据库故障则停止这一轮并结束对话。模型请求失败时 Claude Code 重试一次
（`config/model.ts` 中的 `maxRetries`）；仍然失败时，终端按 HTTP 状态说明原因（key、权限、模型、请求格式、速率限制、超时、
连接或服务器）并结束对话。

外部工具来自本应用 `mcp.json`（Git 会忽略它）中列出的 MCP 服务器。Claude Code 是 MCP 客户端：它启动每个 stdio
服务器或连接每个 streamable HTTP 服务器，把工具以 `mcp__<server>__<tool>` 的名字提供给模型，并调用它们。启动时
应用等待这些服务器；某个服务器失败，或缺少其 `tools` 白名单中列出的工具时停止启动；隐藏该服务器的其他工具，
并打印外部工具名。外部调用需要审批，除非服务器设置了 `"require_approval": false`；它们也计入工具调用上限。
`mcp.example.json` 启动随附的只读番茄钟服务器（`mcp-servers/pomodoro.ts`），把一段时长拆成专注块：

```bash
cp mcp.example.json mcp.json   # 在本应用目录中执行
```

stdio 服务器在 `data/workspace` 中启动，所以 `args` 中的相对路径从那里开始；`"command": "node"` 表示运行本应用的
Node.js。写成 `${NAME}` 的值从本应用的 `.env` 读取，密钥因此不必写进 `mcp.json`。

技能采用 Agent Skills 的目录结构：`skills/` 下每个技能一个目录，其中的 `SKILL.md` 以 YAML 头信息（`name`、
`description`）开头，`references/` 下可以有文本文件。随附的两个技能来自 Python：`study-plan` 把学习目标变成学习
时段的草案，`todo-cleanup` 建议合并重复项、减轻过满的日期，但不修改任何内容。它们分阶段披露：

| 阶段        | 时机                             | 模型收到的内容                                  |
| ----------- | -------------------------------- | ----------------------------------------------- |
| 1. 目录     | 每次请求                         | 每个技能的名字和描述，由 Claude Code 列出       |
| 2. 说明     | 以 `todo:<name>` 调用 `Skill` 后 | `SKILL.md` 正文，作为对话中的一条消息           |
| 3. 参考文件 | `read_skill_file(name, path)`    | `references/*.md` 或 `*.txt` 文件，作为工具结果 |

应用在启动时检查每个技能（有错误时停止启动），并把检查过的技能作为一个小插件交给 Claude Code，插件在每次启动时
重写到 `data/todo_skills_plugin`；因此 Claude Code 把它们列为 `todo:study-plan` 和 `todo:todo-cleanup`，它自带的
技能保持隐藏。一次加载计入工具调用上限，并且必须单独成批。`read_skill_file` 只读取本对话最近加载的两个技能
（保存在 `data/active_skills.sqlite`）。技能是来自审阅过的文件的指导：不能跳过审批、校验或上限。要添加技能，
创建 `skills/<name>/SKILL.md` 并重启。没有 `skills/` 目录时，既没有技能工具，也没有技能提示词。

Claude Code 的系统提示词在整个会话里固定，所以已保存的待办通过另外两条路到达模型：每次输入到达时，
`UserPromptSubmit` hook 查询数据库，把当前列表加在这次输入旁边；每次保存或删除的结果也会列出修改后的
全部待办。旧列表会留在对话里，提示词告诉模型以最新的列表为准。

Claude Code 只会调用 Anthropic Messages API，所以 `agent/model/` 启动一个本机桥接器，把它的请求
转换成 Groq 的 OpenAI 兼容格式，再把回答转回来。Groq key 不会离开本进程；Claude Code 拿到的是只对
桥接器有效的随机令牌。桥接器属于基础设施，学习时可以跳过（见[版本指南](docs/VERSIONS.zh-CN.md)的附录）。

## 运行

要求 Node.js 22 或更高版本。在仓库根目录执行一次 `npm install`。模型配置放在本应用自己的 `.env`
（从 [`.env.example`](.env.example) 复制）：

```dotenv
GROQ_API_KEY=your-api-key
AGENT_MODEL=openai/gpt-oss-20b
GROQ_BASE_URL=https://api.groq.com
SUMMARY_TRIGGER_TOKENS=500
```

```bash
npm run todo-claude-agent-sdk
```

输入 `exit` 或 `quit`，或按 Ctrl+C、Ctrl+D 退出。只读取本应用的 `.env`，Git 会忽略它。Claude Code
自己的文件写到 `data/todo_claude_home`，工作目录是 `data/workspace`。不会加载你的 `~/.claude` 设置、
CLAUDE.md 和 MCP 服务器（只加载本应用的 `mcp.json`），Claude Code 的内置工具（Bash、Read、Edit……）除 `Skill` 外都已关闭。已保存的待办、对话、工具历史、草案和已加载的技能
都持久保存在 `data/` 下。

## 结构

```text
todo-list-assistant-claude-agent-sdk/
  main.ts                 启动顺序与关闭
  console.ts              对话菜单与 You: / Assistant: 循环
  terminal.ts             readline 输入
  mcp.example.json        可共享的 mcp.json：随附的番茄钟服务器
  mcp-servers/pomodoro.ts 小型 stdio MCP 服务器，由 Claude Code 启动
  skills/                 来自 Python 的技能：SKILL.md 及其参考文件
  config/                 .env、模型设置、上限、mcp.json 与数据目录
  agent/
    model/                Groq 桥接（Anthropic Messages <-> Chat Completions）
      index.ts            唯一的导出：startModelBridge()
    runtime.ts            Claude Code 选项与聊天会话
    conversations.ts      已保存的对话：列出、新建、恢复、检查最后一轮
    summaries.ts          何时摘要，以及 /compact 请求
    hooks.ts              hook：每次输入附上当前待办，记录工具调用
    approval.ts           canUseTool：先检查批次规则，再放行本地工具或询问
    tool-batches.ts       每次回复的工具调用；批次规则
    turn-control.ts       每次输入的工具调用额度，以及工具要求的停止
    errors.ts             输入错误与存储错误
    mcp.ts                外部 MCP 服务器：Claude Code 配置与启动检查
    skills.ts             技能加载器与 Claude Code 读取的插件
    active-skills.ts      每个对话最近加载的技能
    tool-history.ts       工具历史数据库：记录与读取，保留最新十条
    schemas.ts            草案请求与草案的 schema、要求检查
    draft.ts              单独的结构化输出查询、检查与回复文本
    drafts.ts             最新草案数据库：每个对话一份
    memory.ts             待办数据库：建表、读取、保存、删除与校验
    prompts.ts            提示词加载、待办列表与草案格式化
    prompt-templates/     发给模型的 Markdown
    tools/                本地工具（含 read_skill_file）与进程内 MCP 服务器
  utils/async-queue.ts    把终端输入送给 Claude Code 的队列
  tests/                  离线测试与需显式开启的运行时测试
  docs/VERSIONS.md        版本学习指南
```

## 检查

```bash
npm run test:claude-agent-sdk                              # 离线测试
TODO_TEST_CLAUDE_RUNTIME=1 npm run test:claude-agent-sdk   # Claude Code CLI + 桥接器 + 模拟 Groq
```

测试使用临时目录、假 key 和本机模拟的 Groq，从不读取本应用的 `.env`，也不调用 Groq。
