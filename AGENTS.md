# Repository Instructions

## English

- Each folder in `src/agent-apps/` is an independent application with its own
  `AGENTS.md`; follow it for work inside that folder. Applications never import each
  other's modules and keep their own start script, `.env`, `mcp.json`, skills and
  `data/`.
- The applications are TypeScript ports of the Python applications with the same
  names in the `agents` repository. Keep behavior aligned with them and document
  intentional differences in the application's docs.
- Use strict TypeScript, ESM with `.js` import suffixes, and Node.js 22 or later.
  Prettier owns formatting and ESLint (typescript-eslint, type-checked) owns code
  rules; do not add rules that conflict with Prettier. Model-visible Markdown in
  `prompt-templates/` and `skills/` is excluded from formatting.
- Before finishing a code change, run `npm run check` (tsc, ESLint, Prettier check
  and Vitest). Tests use fake models, temporary files and local servers only; never
  real credentials, personal MCP configuration or personal data.
- Keep `AGENTS.md` and `CLAUDE.md` byte-for-byte identical, English first and the
  matching Simplified Chinese second.

## 中文

- `src/agent-apps/` 下的每个目录都是独立应用，并有自己的 `AGENTS.md`；在该目录内工作时
  遵循它。应用之间不互相导入模块，各自保留启动脚本、`.env`、`mcp.json`、技能和 `data/`。
- 这些应用是 `agents` 仓库中同名 Python 应用的 TypeScript 移植。行为与原版保持一致，
  有意的差异写在应用自己的文档中。
- 使用严格模式的 TypeScript、带 `.js` 导入后缀的 ESM，以及 Node.js 22 或更高版本。
  Prettier 负责格式，ESLint（typescript-eslint，带类型检查）负责代码规则；不要添加与
  Prettier 冲突的规则。`prompt-templates/` 和 `skills/` 中模型可见的 Markdown 不参与格式化。
- 完成代码改动前运行 `npm run check`（tsc、ESLint、Prettier 检查和 Vitest）。测试只使用
  假模型、临时文件和本地服务器，不使用真实凭据、个人 MCP 配置或个人数据。
- `AGENTS.md` 与 `CLAUDE.md` 逐字节一致，先英文后中文。
