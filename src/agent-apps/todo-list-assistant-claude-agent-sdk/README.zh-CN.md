# 待办助手 — Claude Agent SDK（TypeScript）

[English](README.md) | 简体中文

用 Claude Agent SDK 和 Groq 模型重新实现 Python `todo_list_assistant_agent` 的功能，按学习版本逐步
搭建。**当前版本：V4**：带时间工具、计算器、保存在 SQLite 中的学习计划，并能在启动时选择已保存对话的终端对话。每个版本的内容，以及其中哪些部分由 Claude
Code 自带，见 [docs/VERSIONS.zh-CN.md](docs/VERSIONS.zh-CN.md)。

| 工具                | 用途                                   |
| ------------------- | -------------------------------------- |
| `get_current_time`  | 读取本机本地日期和时间                 |
| `calculate`         | 加、减、乘、除两个数                   |
| `save_study_plan`   | 新增计划，或更新同一项目和日期的分钟数 |
| `delete_study_plan` | 删除指定项目和日期的计划               |

学习计划恰好有三个字段：`project`（不能为空）、`minutes`（1 到 1440 的整数）和 `date`（`YYYY-MM-DD`）。
计划保存在 SQLite 数据库 `data/study_plans.sqlite`（表 `study_plans`，同一项目同一天只有一条），重启后
仍在，所有对话共用。每个操作都在事务中使用自己的连接。

## 工作方式

Claude Agent SDK 以子进程方式启动随包附带的 Claude Code CLI。Claude Code 负责运行 Agent 循环并保存
对话历史；本应用提供系统提示词，通过进程内 MCP 服务器提供工具，并读取每一轮的回复。

对话就是 Claude Code 自己的会话记录。启动时菜单列出本应用已保存的对话（最近使用的在前）：输入编号继续某个
对话，输入 `0` 为新对话命名，或输入 `exit` 退出。每个对话有自己的历史，所有对话共用学习计划。菜单直接读取
会话记录文件，不需要 API key。如果某个对话的最后一轮失败了，失败前保存的消息（比如已完成的保存）会保留，
下一次输入从那里接着进行。

Claude Code 的系统提示词在整个会话里固定，所以已保存的计划通过另外两条路到达模型：每次输入到达时，
`UserPromptSubmit` hook 查询数据库，把当前列表加在这次输入旁边；每次保存或删除的结果也会列出修改后的
全部计划。旧列表会留在对话里，提示词告诉模型以最新的列表为准。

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
```

```bash
npm run todo-claude-agent-sdk
```

输入 `exit` 或 `quit`，或按 Ctrl+C、Ctrl+D 退出。只读取本应用的 `.env`，Git 会忽略它。Claude Code
自己的文件写到 `data/claude_home`，工作目录是 `data/workspace`。不会加载你的 `~/.claude` 设置、
CLAUDE.md 和 MCP 服务器，Claude Code 的内置工具（Bash、Read、Edit……）也已关闭。已保存的计划和对话
都持久保存在 `data/` 下。

## 结构

```text
todo-list-assistant-claude-agent-sdk/
  main.ts                 启动顺序与关闭
  console.ts              对话菜单与 You: / Assistant: 循环
  terminal.ts             readline 输入
  config/                 .env、模型设置与数据目录
  agent/
    model/                Groq 桥接（Anthropic Messages <-> Chat Completions）
      index.ts            唯一的导出：startModelBridge()
    runtime.ts            Claude Code 选项与聊天会话
    conversations.ts      已保存的对话：列出、新建、恢复、检查最后一轮
    hooks.ts              UserPromptSubmit hook：每次输入附上当前计划
    memory.ts             学习计划数据库：建表、读取、保存、删除与校验
    prompts.ts            提示词加载与计划列表格式化
    prompt-templates/     发给模型的 Markdown
    tools/                本地工具与进程内 MCP 服务器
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
