# Agent Instructions

## English

These rules apply to this application and its descendants. Follow the user's
current instructions and preserve unrelated changes, especially in the sibling
hand-built application. This application is the TypeScript port of the Python
`todo_list_assistant_create_agent`; keep tool names, tool contracts, State field
names, approval order and limits aligned with it unless the user asks otherwise,
and document every intentional difference in docs/COMPARISON.md.

- Use English for code, comments, TSDoc, tool descriptions, prompts and terminal
  text. Reply to the user in their language. Keep README.md / README.zh-CN.md and
  docs/COMPARISON.md / docs/COMPARISON.zh-CN.md consistent.
- README describes current usage and design. Put comparison lessons and diagrams in
  docs/. Do not create numbered learning versions automatically. Comments describe
  current behavior, not history.
- Use `createAgent` in `agent/agent.ts` and keep the middleware order there. Compose
  behavior through focused middleware factories in `agent/middleware/`, one complete
  responsibility per module, exported from `agent/middleware/index.ts`, and tools in
  `agent/tools/`, assembled by `createTools()`. Keep the draft tool, generator and
  validation in `agent/tools/draft.ts`. Do not reintroduce a hand-maintained
  `StateGraph` or `nodes/` directory without a user requirement.
- Keep console interaction in `console.ts`/`terminal.ts` and resource startup in
  `main.ts`. Fixed models, settings and stores belong to factories and closures;
  conversation data belongs to AgentState. `ToolRuntime` is injected by the agent.
- Each middleware declares only the State fields it reads or writes: LangChain JS
  hook nodes write back every declared field. `createAgent` receives the full
  `AgentState`. Reducers must tolerate `agent.invoke()` resubmitting saved values.
- Keep the one-tool-per-response guard, budget-before-approval order, the
  model-call check in `wrapModelCall`, and matching request/result messages.
- Only `config/app.ts` reads this application's `.env`. Model settings live in
  `config/model.ts`; agent settings and `AGENT_CONFIG` in `config/agent.ts`.
- Skills are trusted `skills/<name>/SKILL.md` directories loaded once at startup.
  State keeps only active names; skill text never bypasses approval, validation or
  limits. MCP servers come from the ignored, application-local `mcp.json`; `${NAME}`
  values resolve only from the local `.env`. MCP tools require approval unless a
  server opts out.
- This application must start and run independently of other applications: its own
  start script, `.env`, `mcp.json`, skills and `data/`. Do not import modules from
  another application. Drafts are not saved records; only explicit writes change
  todos.
- Format only known input errors as tool results. Preserve framework interrupts;
  propagate storage and programming faults. Do not add tool or application retry
  loops.
- Run `npm run typecheck`, `npm run lint`, `npm run format:check` and
  `npm run test:create-agent` (or `npm run check`) for behavior changes, with
  temporary databases, fake models and the local pomodoro server. Never use real
  credentials or personal databases in tests. Report the limits of verification.
- Keep AGENTS.md and CLAUDE.md byte-for-byte identical, English first and the
  matching Simplified Chinese second. Update all copies together.

## 中文

这些规则适用于本应用及其子目录。遵循用户当前指令，保留无关改动，尤其是旁边的手工图应用。
本应用是 Python 版 `todo_list_assistant_create_agent` 的 TypeScript 移植；除非用户另有要求，
工具名、工具契约、State 字段名、审批顺序和限额与其保持一致，每一处有意的差异都记录在
docs/COMPARISON.md 中。

- 代码、注释、TSDoc、工具描述、提示词和终端文案用英文；对话使用用户的语言。README.md /
  README.zh-CN.md 与 docs/COMPARISON.md / docs/COMPARISON.zh-CN.md 保持一致。
- README 介绍当前用法与设计，对照教学与结构图放在 docs/。不自动新增编号学习版本；注释描述
  当前行为，不写历史。
- 在 `agent/agent.ts` 使用 `createAgent` 并在那里维护中间件顺序。通过 `agent/middleware/`
  中职责明确的中间件工厂组合行为，每个模块承载一种完整职责，由 `agent/middleware/index.ts`
  导出；工具放在 `agent/tools/`，由 `createTools()` 组装。草案工具、生成器和校验放在
  `agent/tools/draft.ts`。没有用户要求时，不要重新引入手工维护的 `StateGraph` 或 `nodes/` 目录。
- 终端交互放在 `console.ts`/`terminal.ts`，资源启动放在 `main.ts`。固定的模型、设置和存储
  属于工厂和闭包；对话数据属于 AgentState。`ToolRuntime` 由 Agent 注入。
- 每个中间件只声明自己读写的 State 字段：LangChain JS 的钩子节点会写回所有声明的字段。
  `createAgent` 接收完整的 `AgentState`。reducer 必须能承受 `agent.invoke()` 重新提交已保存的值。
- 保持每次回复只放行一个工具的保护、先占预算后审批的顺序、在 `wrapModelCall` 中检查模型
  调用上限，以及请求与结果消息一一对应。
- 只有 `config/app.ts` 读取本应用的 `.env`。模型设置在 `config/model.ts`；Agent 设置和
  `AGENT_CONFIG` 在 `config/agent.ts`。
- 技能是启动时一次性加载的可信 `skills/<name>/SKILL.md` 目录。State 只保存激活名称；技能
  文本不能绕过审批、校验或限额。MCP 服务器来自被忽略的本应用 `mcp.json`；`${NAME}` 只从
  本地 `.env` 解析。除非服务器关闭审批，MCP 工具都需要审批。
- 本应用必须独立于其他应用启动和运行：有自己的启动脚本、`.env`、`mcp.json`、技能和
  `data/`。不要导入其他应用的模块。草案不是已保存记录；只有明确的写入才会改变待办。
- 只把已知的输入错误格式化为工具结果。保留框架中断；存储和程序错误继续抛出。不要增加
  工具或应用层的重试循环。
- 行为改动后运行 `npm run typecheck`、`npm run lint`、`npm run format:check` 和
  `npm run test:create-agent`（或 `npm run check`），使用临时数据库、假模型和本地番茄钟
  服务器。测试中不得使用真实凭据或个人数据库。如实说明验证范围。
- AGENTS.md 与 CLAUDE.md 逐字节一致，先英文后中文。所有副本一起更新。
