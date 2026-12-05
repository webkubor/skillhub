# AGENTS.md — skillhub

## 这是什么

独立仓库维护的本地 SkillHub：扫描、统计、doctor、本地管理网页。

## 关键文件

- `src/scan.ts`：扫描与 frontmatter 解析（无第三方依赖）。
- `src/cli.ts`：CLI 与本地网页服务。
- `src/web.ts`：本地网页与 API。
- `src/usage.ts`：本地 SQLite：使用记录、生命周期、来源可见性。
- `src/origin.ts`：来源标记侧车（origin），登记在 `~/.config/skillhub/skill-origins.json`，不进仓库。
- `src/scope.ts`：公司边界（scope）裁决、公司痕迹扫描与出口门禁，登记在 `~/.config/skillhub/skill-scopes.json`。
- `src/cli-origin.ts`：`origin` / `scope` 子命令（origin 参数与退出码与 `cs skill origin` 兼容）。
- `src/profile.ts`：每个 Skill 的版本、生命周期、来源、频次、agent 聚合档案。
- `src/agent-run.ts`：网页一键调用本机 Claude Code / Codex 诊断或修复 Skill（命令模板、一次性令牌、来源校验）。
- `DESIGN.md`：本地网页设计契约；改 UI 前先读。
- `SKILL.md`：给 Agent 的接入说明。
- `test/`：node:test 测试。

## 常用命令

```bash
npm install
npm run build
npm test
node dist/cli.js scan --json
node dist/cli.js doctor
node dist/cli.js profile --json
```

## 红线

- 不复制 Skill 正文进本仓库，只保存索引与元数据。
- 网页默认只读。写本地状态的例外只有：`POST /api/visibility`、`POST /api/lifecycle`（只写本地 SQLite 口径）、`POST /api/refresh` / `POST /api/control`（重扫与网页遥控，不写文件）。
- 会拉起子进程的例外只有 `POST /api/agent/run`（及其 `/api/agent/cancel`）：让本机 `claude -p` 或 `codex exec` 诊断/修复某个 Skill。理由：复制提示词再粘贴太绕，而 Agent 本来就跑在本机、用的是用户自己的登录态。边界写死，改动前先过这几条：
  - 服务只监听 `127.0.0.1`；Host 必须是回环名（挡 DNS rebinding），Origin 必须与 Host 同源（挡别的网页跨站调用，包括本机其他端口）。
  - 每次执行要页面现取的一次性令牌（`GET /api/agent/token`），用过即作废、5 分钟过期。
  - 网页只能选 agent（`claude|codex`）、模式（`diagnose|fix`）和 skill 名；命令、参数和提示词全部由服务端按 `src/agent-run.ts` 的固定模板生成，不接受网页传入命令、参数、提示词或路径。
  - 工作目录固定为该 Skill 所在 Git 仓库根（不在仓库时为 Skill 目录）。
  - 诊断只读（claude 禁用 Edit/Write/Bash——用户 settings 的 allow 规则会放行 shell 写操作，所以 Bash 也要禁，codex `--sandbox read-only`）；修复单独按钮、页面确认且请求带 `confirmFix: true`，只放开工作区写（claude `acceptEdits`，codex `workspace-write`），不自动提交；任何模板都不得加 bypass / danger-full-access 类参数。
  - 同一时刻只跑一个任务，10 分钟超时；Agent 不可用时页面退回复制提示词。
- 来源口径 `open|closed` 不自动改 GitHub 可见性、LICENSE 或支付宝商品配置；已公开历史版本和已发放许可证不能靠页面开关收回。
- 公司技能（`scope: company`）与第三方（`origin: opensource:*`）不打包、不替上游管版本。
- 不扫码授权、不对外发布；外部 SkillHub 发布不在本仓库默认能力内。
