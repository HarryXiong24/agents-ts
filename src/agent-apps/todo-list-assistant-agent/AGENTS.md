# Agent Instructions

## English

These rules apply to `todo-list-assistant-agent` and its descendants. Follow the
user's current instructions when they change a convention. Inspect the current code
before describing behavior, and preserve unrelated user changes. This application is
the TypeScript port of the Python `todo_list_assistant_agent`; keep tool names, tool
contracts, State field names, approval order, limits and storage paths aligned with
it unless the user asks otherwise, and document every intentional difference.

### 1. Language and documentation

- Use English for code, comments, TSDoc, tool descriptions, prompts and terminal
  text. Use the user's language in conversation.
- Maintain matching English and Simplified Chinese editions of README.md /
  README.zh-CN.md and docs/VERSIONS.md / docs/VERSIONS.zh-CN.md, consistent in
  capabilities, constraints, paths, examples and verification results.
- README describes current usage and design. The learning guide follows the
  version boundaries confirmed by the user; do not add a version for every fix.

### 2. Comments, descriptions and prompts

- Comments explain current behavior, design reasons, execution order and framework
  conventions: node updates versus full State, reducer merge rules, runtime
  injection, checkpoint persistence and what the model actually receives. No
  version labels or change history in comments.
- A tool's `description` is the model-visible contract: when to use it, required
  arguments, constraints and result meaning. Ordinary comments are not sent to the
  model. Explain injected `ToolRuntime` arguments for developers; never imply that
  the model supplies them.
- Keep tool descriptions and the system prompt consistent with actual names,
  schemas and behavior. Distinguish model guidance from enforced guarantees, saved
  State from model-visible context, and fake-model tests from real-model checks.
- Model-visible Markdown in `agent/prompt-templates/` and `skills/` stays identical
  to the Python application unless the user asks for a change.

### 3. Module boundaries

- `main.ts` composes resources and owns their lifetime; `console.ts` and
  `terminal.ts` own terminal interaction. Agent execution and persistence live in
  `agent/`. Graph nodes live in `agent/nodes/` as ModelNode, ToolsNode,
  SummarizeNode and DraftNode; `agent/graph.ts` only binds fixed dependencies,
  registers nodes and edges, and compiles. Keep node registration keys and the
  `execute_tool` task name.
- Fixed dependencies (models, settings, stores, registries, tool maps) are bound
  through constructors or closures. Conversation data stays in AgentState. Tasks
  receive only State and call data; never pass clients or executors as task
  arguments.
- Tools are grouped by capability in `agent/tools/`; `createTools()` assembles them.
  The draft request tool is `agent/tools/draft.ts`; generation is in
  `agent/nodes/draft.ts`. Approval is `agent/middleware/approval.ts`, observation
  and error formatting `agent/middleware/tool-execution.ts`, composition
  `agent/middleware/index.ts`; approval stays outside observation.
- MCP configuration is `config/mcp.ts`; sessions and wrappers are `agent/mcp.ts`.
  Only this application's ignored `mcp.json` and `.env` are read. External tools
  require approval by default. Sessions close before the process ends.
- Skills are trusted `skills/<name>/SKILL.md` directories loaded once at startup.
  Persist only activation names; `load_skill` returns an artifact and the tools node
  commits the name. Reject mixed `load_skill` batches before effects. Skill text
  never bypasses validation, approval or limits.

### 4. Independence and data

- This application must start and run independently of other applications in the
  repository: its own start script, `.env`, `mcp.json`, skills and `data/`. Do not
  import modules from another application.
- Never read real credentials, personal MCP configuration or personal databases in
  tests. Tests use temporary files, fake models and the local pomodoro server.

### 5. Verification

- For behavior changes, run `npm run typecheck`, `npm run lint`,
  `npm run format:check` and `npm run test:agent` (or `npm run check`). Report what
  was actually checked and any gaps, such as no real-provider run.
- For documentation-only edits, check links, anchors, code fences, diagrams,
  bilingual consistency and agreement with the source.

### 6. AGENTS.md and CLAUDE.md

- Keep `AGENTS.md` and `CLAUDE.md` byte-for-byte identical, English first and the
  matching Simplified Chinese second. Update both languages in both files together.

## 中文

这些规则适用于 `todo-list-assistant-agent` 及其子目录。用户当前指令改变约定时以用户为准。
描述行为前先查看当前代码，保留与任务无关的用户改动。本应用是 Python 版
`todo_list_assistant_agent` 的 TypeScript 移植；除非用户另有要求，工具名、工具契约、State
字段名、审批顺序、限额和存储路径都与 Python 版保持一致，并记录每一处有意的差异。

### 1. 语言与文档

- 代码、注释、TSDoc、工具描述、提示词和终端文案使用英文；对话使用用户的语言。
- 同步维护 README.md / README.zh-CN.md 与 docs/VERSIONS.md / docs/VERSIONS.zh-CN.md
  的中英文版本，能力、约束、路径、示例和验证结果保持一致。
- README 介绍当前用法与设计。学习指南遵循用户确认的版本边界，不要为每个修复新增版本。

### 2. 注释、描述与提示词

- 注释说明当前行为、设计原因、执行顺序和框架约定：节点更新与完整 State、reducer 合并
  规则、运行时注入、检查点持久化，以及模型实际收到的内容。注释中不写版本标签或修改历史。
- 工具的 `description` 是模型可见的契约：何时使用、必填参数、约束和结果含义。普通注释
  不会发给模型。为开发者说明注入的 `ToolRuntime` 参数，不要暗示由模型提供。
- 工具描述和系统提示词与实际名称、schema 和行为保持一致。区分模型指导与程序强制保证、
  保存的 State 与模型可见上下文、假模型测试与真实模型验证。
- `agent/prompt-templates/` 和 `skills/` 中模型可见的 Markdown 与 Python 应用保持一致，
  除非用户要求修改。

### 3. 模块边界

- `main.ts` 组合资源并管理生命周期；`console.ts` 和 `terminal.ts` 负责终端交互。Agent
  执行与持久化放在 `agent/`。图节点在 `agent/nodes/` 中，类名为 ModelNode、ToolsNode、
  SummarizeNode、DraftNode；`agent/graph.ts` 只负责绑定固定依赖、注册节点与边并编译。
  保持节点注册名和 `execute_tool` task 名不变。
- 固定依赖（模型、设置、存储、注册表、工具映射）通过构造函数或闭包绑定；对话数据保存在
  AgentState。task 只接收 State 和调用数据，不要把客户端或执行器作为 task 参数传入。
- 工具按能力分组放在 `agent/tools/`，由 `createTools()` 组装。草案请求工具在
  `agent/tools/draft.ts`，生成逻辑在 `agent/nodes/draft.ts`。审批在
  `agent/middleware/approval.ts`，观察与错误格式化在 `agent/middleware/tool-execution.ts`，
  组合在 `agent/middleware/index.ts`；审批始终在观察外层。
- MCP 配置在 `config/mcp.ts`，会话与包装在 `agent/mcp.ts`。只读取本应用被忽略的
  `mcp.json` 和 `.env`。外部工具默认需要审批。进程结束前关闭会话。
- 技能是启动时一次性加载的可信 `skills/<name>/SKILL.md` 目录。只持久化激活名称；
  `load_skill` 返回 artifact，由工具节点提交名称。混合 `load_skill` 的批次在产生副作用前
  被拒绝。技能文本不能绕过校验、审批或限额。

### 4. 独立性与数据

- 本应用必须独立于仓库中的其他应用启动和运行：有自己的启动脚本、`.env`、`mcp.json`、
  技能和 `data/`。不要导入其他应用的模块。
- 测试中不得读取真实凭据、个人 MCP 配置或个人数据库。测试使用临时文件、假模型和本地
  番茄钟服务器。

### 5. 验证

- 行为改动后运行 `npm run typecheck`、`npm run lint`、`npm run format:check` 和
  `npm run test:agent`（或 `npm run check`）。如实报告实际检查了什么，以及缺口，例如没有
  使用真实服务商运行。
- 仅改文档时，检查链接、锚点、代码块、结构图、中英文一致性以及与源码是否一致。

### 6. AGENTS.md 与 CLAUDE.md

- `AGENTS.md` 与 `CLAUDE.md` 逐字节一致，先英文后中文。规则变化时，两份文件的两种语言
  一起更新。
