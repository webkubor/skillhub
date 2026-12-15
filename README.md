# <picture><source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg"><img src="assets/logo.svg" width="40" height="40" align="center" alt=""></picture> SkillHub

在 Claude Code、Codex 等工具里装了很多 Agent Skills？SkillHub 把它们列在一张本地清单中，让你找到每项技能的来源、版本，以及最近有没有登记过使用结果。

[官网](https://webkubor.github.io/skillhub/) · [安装与快速开始](#安装与快速开始) · [查看技能档案](#技能档案) · [CLI 命令](#命令) · [常见问题](#常见问答与故障排查)

[![CI](https://github.com/webkubor/skillhub/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/webkubor/skillhub/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/webkubor/skillhub?sort=semver)](https://github.com/webkubor/skillhub/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.13-339933.svg)](package.json)

![SkillHub 调用统计页，使用示例数据展示技能使用频次与 Agent 分布](assets/screenshots/console.png)

## 安装与快速开始

准备好 Git，推荐使用 Node.js 24。最低支持 Node.js 22.13.0；使用 23.x 时需要 23.4.0 或更高版本，以便直接使用内置 SQLite。在 macOS 或 Linux 终端运行：

```bash
git clone https://github.com/webkubor/skillhub.git
cd skillhub
npm ci && npm --prefix web ci
npm run build:all
./install.sh
skillhub serve --port 4319
```

在浏览器打开 [本地控制台](http://127.0.0.1:4319)（更多说明见 [SkillHub 官网](https://webkubor.github.io/skillhub/)）。若终端找不到 `skillhub`，可在仓库目录运行 `node dist/cli.js serve --port 4319`。

## 技能档案

![SkillHub 控制台的技能详情，使用示例数据](assets/screenshots/skill-detail.png)

- **查来源。** 查看技能来自哪个目录，核对同名项和版本，再决定维护哪一份。
- **查使用。** 用 `skillhub use` 登记任务结果，之后可按技能、Agent 或时间查看。零条记录表示还没有登记结果。
- **做清理。** 先用 `skillhub doctor` 找格式问题，用 `skillhub audit` 检查发布风险，再决定归档哪些技能。

技能正文保留在原仓库，使用记录保存在本机 SQLite。

## 命令
| 命令 | 用途 |
|---|---|
| `scan` | Skill 清单/分类/来源，`--json` |
| `doctor` | 坏 frontmatter + 自管无版本，退出码 1 表示有问题 |
| `audit [--json]` | 上架前安全与口径冲突门禁（闭源/公开仓冲突、明文密钥、`publish: never`、缺版本号/描述），阻断返回退出码 1 |
| `use <skill> --outcome ...` | 记一次使用（success/partial/failed） |
| `status [--json]` | gh/glab CLI 登录状态（多 host） |
| `relations [--json]` | Skill ↔ GitHub/GitLab 仓库关系：git remote/frontmatter 匹配，按当前账户公开仓校准，分自有开源/自有私有/第三方/未关联 |
| `stats` / `problems` | 次数、成功率、最近使用、问题清单，`--skill` 过滤 |
| `frequency [days]` | 近 N 天使用频次与调用 agent 数，默认 7 天；`--skill` 过滤 |
| `agents` | 按 skill + agent 聚合使用次数；`--skill` 过滤 |
| `profile [<skill>]` | 每个 Skill 的合并档案：版本、生命周期、总次数、7/30 天频次、agent 分布 |
| `lifecycle <skill> <status>` | 设置生命周期 `draft\|active\|deprecated\|archived`，`--note` 写原因 |
| `visibility <skill> open\|closed` | 设置本地开源/闭源口径，`--note` 写原因；不改 GitHub/LICENSE/外部商品配置 |
| `roots [--json]` / `roots import <CortexOS>` | 唯一根清单：`~/.config/skillhub/roots.txt`（自维护）、`roots-third-party.txt`（第三方，只跟上游）；`import` 一次性从 CortexOS 旧位置导入 |
| `list` / `show <name>` / `search <kw>` | 列 skill、看全文（记一次读取）、关键词搜索；`--plain` 只出名字 |
| `init <name>` | 在当前目录按模板建 skill（SKILL.md + evals + CHANGELOG） |
| `install [name\|集合名] [--target] [--copy\|--check\|--uninstall\|--list]` | 把自维护 skill 软链进各 Agent 运行时目录；第三方根不分发；他人同名安装保留不覆盖 |
| `update [--dry-run] [--no-sync]` | 所有 skill 仓只快进同步上游；有未推送/未提交的跳过留人处理；顺带跑一次 `sync` |
| `sync init <私有远端>` | 把 `~/.config/skillhub` 接到你自己的私有 git 仓，用于跨机同步 origins / scopes / company-traces / explicit-skills（roots*.txt 不同步） |
| `sync [--dry-run]` | 提交本机改动、按条目合并远端、推回；同一条目两边改得不同才冲突，冲突时中止且不强推 |
| `progress [--json] [--fetch]` | 每个 skill 仓的版本、tag、与上游差距、未提交、契约欠账；网页「仓库进度」页同源 |
| `validate` / `bump` / `debt` | 契约校验、SemVer 升级（默认预览，`--write` 落地）、版本欠账（只对登记根算） |
| `snapshot` / `diff` / `pack` | 整改前快照、对比快照、确定性 `.skill` 发布包（`publish: never`、`scope: company`、公司痕迹门禁） |
| `eval <skill>` | 评测集触发匹配 + 依赖契约（bins/anyBins/env） |
| `origin` / `scope` | 来源与归属登记（`~/.config/skillhub/skill-origins.json`、`skill-scopes.json`） |
| `serve` | Hono 单端口服务（托管极简侧栏 Next.js 控制台、REST API 与 `/api/events` SSE 推流） |
| `ui <tab\|focus\|search\|theme\|refresh>` | 通过 SSE 实时遥控已打开的本地网页（切页、弹抽屉、过滤、换主题、刷新） |

扫描根只来自唯一根清单：自维护根 → 第三方根 → 各 Agent 运行时目录（`skillhub runtimes` 查看），软链会跟随；同名按这个顺序去重，源码优先于安装副本。根清单、来源/归属登记、公司痕迹词表（`company-traces.txt`）都是个人机器登记，放 `~/.config/skillhub`（`SKILLHUB_CONFIG_DIR` 可改），不进本仓。
`SKILLHUB_DATA_DIR` 可改 SQLite 位置；`--root` 可改扫描根（可重复）。

## 文档
- [DESIGN.md](DESIGN.md)：Bloom OKLCH 视觉体系、品牌 Logo 与组件契约。
- [ADR-001 技术决策](docs/adr-001-tech-stack.md)：为什么使用本地 SQLite 与独立 CLI。
- [SkillPay 合同审阅](docs/skillpay-contract-notes.md)：售卖自有 SKILL 的边界、开源/闭源切换的法律含义与上架清单。
- [线上分发平台清单](docs/distribution-platforms.md)：腾讯云 SkillHub / 支付宝 SkillPay，仅登记未接入。
- [SKILL.md](SKILL.md)：给 Agent 的用法说明。

### 自动记录技能读取

有本机 SkillHub CLI 后，运行 `node integrations/agent-hooks/install.mjs` 注册 Claude Code 的成功工具回执钩子，并启用 Codex 本地会话回执采集。Claude Code 在新会话加载配置，Codex 在查看读取记录或刷新控制台时增量采集启用之后的新回执。外部工具成功返回技能正文后可调用 `skillhub record-read <skill> --agent <id> --session <id>`，记录来源为 `cli`。直接文件读取需要工具回执含可核对的正文。读取表仅保留技能名、来源、会话、时间和去重键，不复制正文。扫描、列目录、仅出现在技能清单中的条目不会产生事件。

`skillhub reads --json` 显示读取。执行有明确验收命令的技能时，用 `skillhub run <技能名> -- <命令> [参数...]` 承载该步骤，可用 `SKILLHUB_AGENT` 和 `SKILLHUB_SESSION` 指定身份，命令的退出状态生成单独的结果，`skillhub stats --json` 查看。普通会话结束不推定技能结果。控制台的「调用分析」分别显示最近读取和执行结果。


同一个安装命令也启用 Hermes、DSH 和 Antigravity 的本机读取采集。打开「调用分析」或执行 `skillhub reads` 时，读取启用之后的 Hermes 会话数据库、DSH 会话日志和 Antigravity 完整转录。DSH 在没有内置 Zstandard 解码的 Node 版本上需要 `zstd` 在 PATH 中。每条读取都要能与成功返回的正文核对。已有会话记录无需迁移，技能正文和工具输出不会写入 SkillHub 数据库。


### 收起默认技能入口

在 `~/.config/skillhub/explicit-skills.txt` 中每行填写一个技能的完整名称。空行和以 `#` 开头的行会被忽略。SkillHub 和支持该文件的 CortexOS 共享这份本机名单。默认扫描、控制台和搜索收起这些入口，`skillhub profile <名称>` 与 `cs skill show <名称>` 仍可按完整名称访问。名单也可通过 `SKILLHUB_EXPLICIT_SKILLS_FILE` 指定。第三方技能文件可照常更新。

## 配置与环境变量

| 环境变量 / 文件 | 默认值 | 说明 |
|---|---|---|
| `SKILLHUB_CONFIG_DIR` | `~/.config/skillhub` | 个人根清单（`roots.txt`）、来源归属（`skill-origins.json` / `skill-scopes.json`）与隐私词表目录 |
| `SKILLHUB_DATA_DIR` | `~/.local/share/skillhub` | 本地 SQLite 遥测数据库存储目录 |
| `SKILLHUB_EXPLICIT_SKILLS_FILE` | `~/.config/skillhub/explicit-skills.txt` | 默认收起、按全名调用的技能名单 |
| `SKILLHUB_AGENT` / `SKILLHUB_SESSION` | 自动识别 | 运行 `skillhub run` 时显式标记调用 Agent 与会话 ID |

本地控制台提供只读及本地配置 REST API（`GET /api/scan`、`/api/doctor`、`/api/stats`、`/api/relations`、`/api/profiles`、`/api/progress`、`POST /api/visibility` 与 `GET /api/events` SSE 推流）。

## 常见问答与故障排查

- **终端提示 `command not found: skillhub`？**
  检查 `~/.local/bin` 是否在 `PATH` 中，或重新运行 `./install.sh`；也可直接在仓库目录执行 `node dist/cli.js <命令>`。
- **Node.js 报 `node:sqlite` 不存在？**
  升级到 Node.js `>=22.13.0`（推荐 `24.x`）；若使用 `23.x` 需 `>=23.4.0`。
- **多台电脑如何同步 `origins` / `scopes` 且不冲突？**
  执行 `skillhub sync init <你的私有 Git 远端>` 后日常运行 `skillhub sync`（`skillhub update` 会顺带执行）。`roots*.txt` 为本机目录布局不同步。
- **发现问题或有功能建议？**
  前往 [SkillHub 官网](https://webkubor.github.io/skillhub/) 点击「反馈」，或在 [GitHub Issues](https://github.com/webkubor/skillhub/issues) 提交工单。
