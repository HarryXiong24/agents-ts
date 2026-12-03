# agents-ts

[English](README.md) | 简体中文

Python `agents` 仓库中 LangGraph 待办助手的 TypeScript 移植版。每个应用位于独立目录，
有自己的启动命令、`.env`、`mcp.json`、技能和 `data/` 目录，可以互不干扰地独立运行。

| 应用                                                                                        | 构建方式                                           | 启动                            | Python 原版                                           |
| ------------------------------------------------------------------------------------------- | -------------------------------------------------- | ------------------------------- | ----------------------------------------------------- |
| [todo-list-assistant-agent](src/agent-apps/todo-list-assistant-agent)                       | 手工搭建的 LangGraph `StateGraph`                  | `npm run todo-agent`            | `src/agent_apps/todo_list_assistant_agent`            |
| [todo-list-assistant-create-agent](src/agent-apps/todo-list-assistant-create-agent)         | LangChain `createAgent` + 中间件                   | `npm run todo-create-agent`     | `src/agent_apps/todo_list_assistant_create_agent`     |
| [todo-list-assistant-claude-agent-sdk](src/agent-apps/todo-list-assistant-claude-agent-sdk) | Claude Agent SDK + Groq，按版本逐步搭建（当前 V1） | `npm run todo-claude-agent-sdk` | `src/agent_apps/todo_list_assistant_agent` (features) |

## 安装

要求 Node.js 22 或更高版本。

```bash
npm install
cp src/agent-apps/todo-list-assistant-agent/.env.example src/agent-apps/todo-list-assistant-agent/.env
cp src/agent-apps/todo-list-assistant-create-agent/.env.example src/agent-apps/todo-list-assistant-create-agent/.env
```

在要使用的 `.env` 中填写 `GROQ_API_KEY`，然后用表中的命令启动应用。各应用的 README 介绍
功能、MCP 与技能配置以及设计。

## 开发

| 命令                            | 作用                                        |
| ------------------------------- | ------------------------------------------- |
| `npm run typecheck`             | 用 `tsc`（严格模式）做类型检查              |
| `npm run lint`                  | 使用带类型信息的 typescript-eslint 规则检查 |
| `npm run lint:fix`              | ESLint 自动修复                             |
| `npm run format`                | 用 Prettier 格式化                          |
| `npm run format:check`          | 只检查格式，不写文件                        |
| `npm test`                      | 用 Vitest 运行全部离线测试                  |
| `npm run test:agent`            | 手工图应用的测试                            |
| `npm run test:create-agent`     | createAgent 应用的测试                      |
| `npm run test:claude-agent-sdk` | Claude Agent SDK 应用的测试                 |
| `npm run check`                 | 类型检查、lint、格式检查和测试              |

ESLint（`eslint.config.js`）使用 typescript-eslint 带类型检查的推荐规则；
`eslint-config-prettier` 关闭与 Prettier（`.prettierrc.json`）冲突的规则。模型可见的
Markdown（提示词模板和技能）不参与格式化，以便与 Python 应用保持一致。`.vscode/` 设置会在
保存时格式化并应用 ESLint 修复。

测试使用假模型、临时 SQLite 文件和本地 stdio MCP 服务器，从不读取应用的 `.env`、
`mcp.json` 或 `data/`。
