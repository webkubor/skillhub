---
name: skillhub-ops
version: "0.5.1"
description: "CS 侧的 SkillHub 薄消费入口：能读能用 skillhub 的清单、健康、统计、Skill 生命周期/开源闭源档案与本地网页，不在 CS 承载 Skills 管理逻辑。触发条件：用户要盘点/统计本机 Skills、查格式健康、看使用统计、查 Skill 生命周期与来源口径、启动本地 SkillHub 网页。触发词：skillhub、技能盘点、技能统计、技能 doctor、技能生命周期、开源闭源、本地技能网页。管理实现在独立仓，不在 CS。"
license: MIT
author: webkubor
category: devops
platforms: [linux, macos]
metadata:
  openclaw:
    tags: [skillhub, cs-plugin, consumer]
    requires:
      bins: [skillhub]
      env: []
---

# SkillHub（CS 薄消费端）

## 定位

CS 保持轻量。Skills 的管理真源在**独立仓** `~/dev/agent-infra/skillhub`；本插件只是让 CS 里的 Agent **能读能用** skillhub，不复制管理逻辑、不做第二真源。

## 能读能用

```bash
skillhub scan --json              # 清单/分类/来源
skillhub doctor                   # 格式健康
skillhub audit                    # 发布前门禁（含 publish: never）
skillhub reads --json             # 已确认正文读取（可按 --skill / --session 查询）
skillhub stats --json             # 执行结果统计，与读取分开
skillhub profile --json           # 每 Skill 版本/生命周期/来源/频次/agent 档案
skillhub visibility <skill> closed --note "commercial build"  # 本地口径，不改远端
skillhub run <skill> -- <command>  # 按实际命令退出状态记结果
skillhub use <skill> --outcome success|partial|failed   # 兼容已有人工结果登记
skillhub serve --port 4319        # 只读网页
```

自动读取覆盖 CS 的 `cs skill show`、Codex 的本地工具回执和 Claude Code 的成功读取钩子、Hermes 和 DSH 的本机工具回执，以及 Antigravity 的完整转录。扫描不产生读取事件。

首次需要 `skillhub install`（独立仓 `install.sh`）把 CLI 装到 `~/.local/bin`。

## 边界

- 不把 Skills 管理命令（bump/diff/snapshot/pack/telemetry）塞进 CS。
- 遥测真源是 skillhub 的本地 SQLite，不写 CS Supabase。
- 实现细节与版本以独立仓 `SKILL.md` / `docs/adr-001-tech-stack.md` 为准，此处不复述。
