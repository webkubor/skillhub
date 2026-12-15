# Changelog

## 1.3.0 (2026-12-15)

官宣官网上线、SEO/GEO 全面补齐、统一埋点与用户反馈接入，以及首个正式 GitHub Release。

- 新增 SkillHub 官宣站点（`https://webkubor.github.io/skillhub/`）与 GitHub Pages 自动部署工作流，配套离线盘点报告工具定价与政策页。
- 接入统一埋点（`api.webkubor.online/v1/analytics/events`）与在线反馈弹窗（`api.webkubor.online/v1/feedback/submit`），同时覆盖本地控制台与公开官网。
- 补齐 SEO / GEO 与 AI 可读性基建：生成 1200×630 `og-image.png`、`favicon.ico`、`apple-touch-icon.png`，完善 `SoftwareApplication` + `FAQPage` JSON-LD、全站 `sitemap.xml`、`.well-known/security.txt`、`humans.txt`、仓库与站点双 `llms.txt` 及 `.github/copilot-instructions.md`。
- 重构接入 `@webkubor/agent-kit` 的运行时注册表，登记 `skillhub://` macOS URL 协议。
- 补齐 `SECURITY.md`、`CONTRIBUTING.md`、Issue 模板与 README 安装/配置/FAQ 章节。

## 1.2.0 (2026-12-04)

个人配置跨机同步：origins / scopes 搬进 `~/.config/skillhub` 后，不再跟着 CortexOS 的 git 同步到其他机器，这一版补上。

- 新增 `sync init <私有远端>`：把 `~/.config/skillhub` 做成 git 仓并接上 owner 自己的私有远端。只同步 `skill-origins.json`、`skill-scopes.json`、`company-traces.txt`、`explicit-skills.txt`；`roots*.txt` 是本机目录布局，每台机器各自维护。第二台机器接入时先备份本机文件，两边都有的同一条目以远端为准，本机独有的条目合并后推上去。
- 新增 `sync`：提交本机改动 → 拉远端 → 推回。合并按条目进行（origins 按 key、scopes 按 name、txt 按行），两台机器同时追加不会冲突；同一条目两边改得不一样才中止合并、保留本机文件并退出 1，不强推。
- `update` 顺带跑一次配置同步，结果写进 `autoupdate-last.json` 的 `sync` 字段；`--no-sync` 关掉。未启用同步时只记 `not-configured`，不算失败。
- `origin` 登记落盘按 key 排序，让多机 diff 稳定。

关联：webkubor/skillhub#7

## 1.1.0 (2026-12-04)

skill 管理整体归集到 skillhub：此前根清单、版本、安装、同步、评测散在 CortexOS（`cs skill` 十几个子命令）和一个写死仓库列表的 launchd 脚本里，各算各的数。

- 唯一根清单：`~/.config/skillhub/roots.txt` / `roots-third-party.txt`，`roots import` 一次性从 CortexOS 导入；scan、install、update、progress、debt 都读这一份。
- 自 CortexOS 迁入：`list` / `show` / `search` / `init` / `install` / `validate` / `bump` / `debt` / `snapshot` / `diff` / `pack` / `eval` / `origin` / `scope`，以及 manifest 契约（`src/contract.ts`）。
- 新增 `update`（替代 skill-autoupdate 写死的仓库列表，只快进）与 `progress`（每仓版本 / tag / 同步 / 欠账），网页新增「仓库进度」页签和 `/api/progress`。
- 行为变化：`install` 不再分发第三方根；`debt` 只对登记根算欠账，运行时目录里工具自带的副本单列为 `unregistered`；公司痕迹词表改读本机 `company-traces.txt`，不写进公开源码。

提出：owner；关联：webkubor/skillhub#7
