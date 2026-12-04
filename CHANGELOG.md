# Changelog

## 1.1.0 (2026-12-04)

skill 管理整体归集到 skillhub：此前根清单、版本、安装、同步、评测散在 CortexOS（`cs skill` 十几个子命令）和一个写死仓库列表的 launchd 脚本里，各算各的数。

- 唯一根清单：`~/.config/skillhub/roots.txt` / `roots-third-party.txt`，`roots import` 一次性从 CortexOS 导入；scan、install、update、progress、debt 都读这一份。
- 自 CortexOS 迁入：`list` / `show` / `search` / `init` / `install` / `validate` / `bump` / `debt` / `snapshot` / `diff` / `pack` / `eval` / `origin` / `scope`，以及 manifest 契约（`src/contract.ts`）。
- 新增 `update`（替代 skill-autoupdate 写死的仓库列表，只快进）与 `progress`（每仓版本 / tag / 同步 / 欠账），网页新增「仓库进度」页签和 `/api/progress`。
- 行为变化：`install` 不再分发第三方根；`debt` 只对登记根算欠账，运行时目录里工具自带的副本单列为 `unregistered`；公司痕迹词表改读本机 `company-traces.txt`，不写进公开源码。

提出：owner；关联：webkubor/skillhub#7
