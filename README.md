# agents-ts

English | [简体中文](README.zh-CN.md)

TypeScript ports of the LangGraph todo assistants from the Python `agents`
repository. Each application lives in its own folder, has its own start command,
`.env`, `mcp.json`, skills and `data/` directory, and can run independently of the
other.

| Application                                                                                 | Built with                                                 | Start                           | Python original                                       |
| ------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------- | ----------------------------------------------------- |
| [todo-list-assistant-agent](src/agent-apps/todo-list-assistant-agent)                       | Hand-built LangGraph `StateGraph`                          | `npm run todo-agent`            | `src/agent_apps/todo_list_assistant_agent`            |
| [todo-list-assistant-create-agent](src/agent-apps/todo-list-assistant-create-agent)         | LangChain `createAgent` + middleware                       | `npm run todo-create-agent`     | `src/agent_apps/todo_list_assistant_create_agent`     |
| [todo-list-assistant-claude-agent-sdk](src/agent-apps/todo-list-assistant-claude-agent-sdk) | Claude Agent SDK + Groq, built version by version (now V1) | `npm run todo-claude-agent-sdk` | `src/agent_apps/todo_list_assistant_agent` (features) |

## Setup

Requirements: Node.js 22 or later.

```bash
npm install
cp src/agent-apps/todo-list-assistant-agent/.env.example src/agent-apps/todo-list-assistant-agent/.env
cp src/agent-apps/todo-list-assistant-create-agent/.env.example src/agent-apps/todo-list-assistant-create-agent/.env
```

Fill in `GROQ_API_KEY` in each `.env` you use, then start an application with the
command in the table. Each application's README explains its features, MCP and
skills configuration and design.

## Development

| Command                         | What it does                                   |
| ------------------------------- | ---------------------------------------------- |
| `npm run typecheck`             | Type-check everything with `tsc` (strict mode) |
| `npm run lint`                  | ESLint with type-aware typescript-eslint rules |
| `npm run lint:fix`              | ESLint with automatic fixes                    |
| `npm run format`                | Format with Prettier                           |
| `npm run format:check`          | Check formatting without writing               |
| `npm test`                      | Run all offline tests with Vitest              |
| `npm run test:agent`            | Tests of the hand-built graph application      |
| `npm run test:create-agent`     | Tests of the createAgent application           |
| `npm run test:claude-agent-sdk` | Tests of the Claude Agent SDK application      |
| `npm run check`                 | typecheck, lint, format check and tests        |

ESLint (`eslint.config.js`) uses typescript-eslint's type-checked recommended rules;
`eslint-config-prettier` turns off rules that would conflict with Prettier
(`.prettierrc.json`). Model-visible Markdown (prompt templates and skills) is
excluded from formatting so it stays identical to the Python applications. The
`.vscode/` settings format on save and apply ESLint fixes.

Tests use fake models, temporary SQLite files and a local stdio MCP server; they
never read an application's `.env`, `mcp.json` or `data/`.
