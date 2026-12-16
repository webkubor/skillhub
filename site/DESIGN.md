# SkillHub 官网设计规范 (`site/`)

> 适用范围：`https://skillhub.webkubor.online/`（[site/](.) 全站：首页、定价、条款、隐私、退款、联系）。

## 1. 视觉方向与品牌色阶

- **主题来源**：直接取自 [assets/logo-dark.svg](assets/logo-dark.svg) 的冰蓝到薰衣草紫渐变（`#7bb3e2` → `#afa0de`），承载在深炭夜空画布 `#0b0d13` 上，与本地控制台 `Obsidian Morandi` 保持同一世界观。
- **核心 Tokens（全站及 `product.css` 共用）**：
  - `--bg: #0b0d13`（画布底色）
  - `--surface: #121622`（主工作台与卡片表层）
  - `--surface-2: #191f2f`（次级控件、分段切换、表头）
  - `--line: rgba(159, 202, 238, 0.14)`（1px 建筑分割线）
  - `--fg: #f3f6fc`（主正文，WCAG AA+）
  - `--muted: #9aa6be`（次要说明，对比度 > 5.5:1）
  - `--accent: #7bb3e2` / `--accent-lav: #afa0de` / `--accent-grad: linear-gradient(135deg, #9fcaee 0%, #afa0de 100%)`
  - `--ok: #5cd69c` / `--warn: #e5b869` / `--danger: #ea7b7b`

## 2. 排版与字号纪律

- **字体族**：正文 `PingFang SC` / 系统无衬线 + 代码/终端输出等宽字体 `ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`（2 个字体族）。
- **字号台阶**：除顶栏品牌与 Hero `<h1>`（`clamp(36px, 5.6vw, 60px)`）外，正文锁定 3 个尺度：`--text-h2`（`28px`）、`--text-body`（`15px`）、`--text-sm`（`13px`），首屏绝不出现 `< 13px` 的字。

## 3. 结构与交互门禁（遵循 `gemini-frontend-design` + `owner-baseline`）

1. **零装饰杂讯**：不使用眉标（eyebrow）、`01/02/03` 编号前缀、无交互胶囊标签（`agent-pill`）或嵌套卡中卡；每块内容区最多 1 个主 CTA 按钮。
2. **可交互产品舞台替代空态截图**：首屏直接展示可点击的 SkillHub 本地控制台演示台（支持切换「全部 Skills」「调用统计」「安全门禁」视图并点击查看单条 Skill 详情与 Agent 分布），严禁贴“暂无记录”的空态截图或无 `height: auto` 的变形图片。
3. **CLI 实况演示**：下方能力区提供可切换的 `scan` / `doctor` / `audit` / `sync` 真实终端输出预览，避免纯文字罗列。
4. **全站统一与双端验收**：所有子页复用同一套深色 tokens，并在 `1280×900` 桌面与 `390×844` 手机实测零遮挡、零横向溢出、0 控制台报错后部署至 Cloudflare Pages (`skillhub`)。
