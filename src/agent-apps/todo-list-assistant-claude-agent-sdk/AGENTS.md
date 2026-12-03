# Agent Instructions

## English

- This application rebuilds the features of the Python
  `src/agent_apps/todo_list_assistant_agent` with the Claude Agent SDK, following
  that application's `docs/VERSIONS.md` learning path one version at a time.
  Implement only the version the user asks for; do not add later versions early.
- For every version, state what Claude Code provides by itself (for example the
  ReAct loop in V1) and what remains application code, in docs/VERSIONS.md and
  docs/VERSIONS.zh-CN.md. Keep the guides' structure: overview table, then per
  version a learning goal, component diagram, building blocks, mapping from the
  Python version, reading order, exercises, self-check and verification. Update the
  README's current version.
- The model is Groq. Claude Code reaches it only through the bridge in
  `agent/model.ts`. The Groq key stays in this process; Claude Code receives the
  bridge's per-run token. Never pass the Groq key to the subprocess.
- Keep tool names, tool descriptions, prompts and behavior aligned with the Python
  application at the same version, and document every intentional difference.
  Model-visible prompt text comes from the Python templates, limited to what the
  current version supports.
- Use English in code, comments, prompts and terminal text. Maintain matching
  English and Simplified Chinese READMEs and version guides.
- Keep this application independent of the other applications: its own start
  script, `.env` and `data/`; never import their modules.
- Keep isolation explicit: an app-local `CLAUDE_CONFIG_DIR`, a workspace under
  `data/`, no filesystem setting sources, strict MCP configuration and only the
  built-in tools a version needs. `options.env` replaces the subprocess
  environment, so build it from `process.env`.
- Test with temporary directories, a fake key and the loopback mock of Groq. Run
  `npm run check` and, for runtime changes,
  `TODO_TEST_CLAUDE_RUNTIME=1 npm run test:claude-agent-sdk`. Live Groq checks are
  optional and short; never print the key. Report the limits of verification.
- Keep AGENTS.md and CLAUDE.md byte-for-byte identical, with English before Chinese.

## 中文

- 本应用用 Claude Agent SDK 重新实现 Python `src/agent_apps/todo_list_assistant_agent` 的功能，
  按该应用 `docs/VERSIONS.md` 的学习路线逐个版本推进。只实现用户要求的版本，不要提前加入后续版本。
- 每个版本都要在 docs/VERSIONS.md 和 docs/VERSIONS.zh-CN.md 中说明哪些部分由 Claude Code 自带
  （例如 V1 的 ReAct 循环），哪些仍是应用代码。保持指南结构：先是总览表，每个版本依次写学习目标、
  组件图、组成部分、与 Python 版的对应、阅读顺序、练习、自查和验证。同时更新 README 的当前版本。
- 模型使用 Groq。Claude Code 只能通过 `agent/model.ts` 中的桥接器访问它。Groq key 只留在本进程；
  Claude Code 拿到的是桥接器每次运行生成的令牌。不得把 Groq key 传给子进程。
- 工具名、工具描述、提示词和行为与 Python 应用在同一版本时保持一致，每一处有意的差异都要记录。
  模型可见的提示词取自 Python 模板，并限定在当前版本支持的内容。
- 代码、注释、提示词和终端文案使用英文。同步维护中英文 README 和版本指南。
- 保持本应用独立于其他应用：有自己的启动脚本、`.env` 和 `data/`，不导入其他应用的模块。
- 明确保持隔离：应用专用的 `CLAUDE_CONFIG_DIR`、`data/` 下的工作目录、不加载文件系统设置来源、
  严格的 MCP 配置，只开放当前版本需要的内置工具。`options.env` 会替换子进程环境变量，因此要基于
  `process.env` 构造。
- 测试使用临时目录、假 key 和本机模拟的 Groq。运行 `npm run check`；改动运行时行为时再运行
  `TODO_TEST_CLAUDE_RUNTIME=1 npm run test:claude-agent-sdk`。真实 Groq 检查是可选的且要简短，
  不得打印 key。如实说明验证范围。
- AGENTS.md 和 CLAUDE.md 逐字节一致，先英文后中文。
