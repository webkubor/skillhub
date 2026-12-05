#!/usr/bin/env node
// 重拍 README 截图：用固定的示例技能和使用记录起一个隔离的控制台，再用浏览器截图。
// 不读你本机真实的技能根、使用记录和个人配置。
//
// 用法（先 npm run build:all）：
//   PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core node scripts/screenshots.mjs
// 依赖：playwright-core（不是本仓依赖，用 PLAYWRIGHT_CORE 指过去）和本机 Google Chrome。
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cli = join(repo, 'dist/cli.js');
const DEMO = '/tmp/skillhub-demo-skills';
const STATE = '/tmp/skillhub-demo-state';
const PORT = Number(process.env.PORT ?? 4395);
const OUT = join(repo, 'assets/screenshots');

// [分类, 名字, 版本, 描述, 开源?, 总调用, 部分, 失败, 近 7 天]
const SKILLS = [
  ['release', 'release-brief', '2.4.0', '把已合入的改动整理成发布说明，标出用户可见变化与升级事项。', true, 146, 8, 3, 48],
  ['quality', 'interface-audit', '1.6.0', '检查接口改动的兼容性，列出破坏性变更与迁移步骤。', true, 108, 6, 2, 36],
  ['data', 'schema-review', '1.3.2', '审阅数据库表结构变更，指出索引、约束与回滚风险。', false, 86, 4, 2, 28],
  ['ops', 'incident-timeline', '1.1.0', '把告警、日志与聊天记录整理成故障时间线。', true, 72, 4, 2, 24],
  ['docs', 'doc-link-check', '0.9.1', '扫描文档里的失效链接与过期锚点。', true, 65, 3, 2, 21],
  ['quality', 'test-plan', '1.4.0', '根据需求与改动范围生成测试计划与验收清单。', true, 58, 3, 2, 19],
  ['data', 'query-profile', '0.8.0', '分析慢查询的执行计划，给出改写与索引建议。', false, 47, 2, 1, 16],
  ['release', 'changelog-lint', '1.0.3', '检查 CHANGELOG 条目格式、版本号与日期是否一致。', true, 38, 2, 1, 13],
  ['design', 'contrast-check', '0.6.0', '检查界面配色的文字与图形对比度。', true, 30, 2, 1, 10],
  ['ops', 'support-digest', '0.5.2', '汇总工单与用户反馈，归并重复问题。', false, 24, 1, 1, 8],
  ['quality', 'fixture-builder', '0.4.0', '按接口契约生成测试夹具数据。', true, 18, 1, 0, 6],
  ['data', 'migration-notes', '0.7.1', '为数据库迁移写操作说明与回滚步骤。', true, 12, 1, 0, 4],
];
const AGENTS = ['claude', 'codex', 'gemini'];

function seed() {
  rmSync(DEMO, { recursive: true, force: true });
  rmSync(STATE, { recursive: true, force: true });
  mkdirSync(join(STATE, 'data'), { recursive: true });
  mkdirSync(join(STATE, 'config'), { recursive: true });
  for (const [category, name, version, description] of SKILLS) {
    const dir = join(DEMO, category, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'SKILL.md'),
      `---\nname: ${name}\nversion: ${version}\ndescription: ${description}\ncategory: ${category}\nlicense: MIT\n---\n\n# ${name}\n\n${description}\n\n## 输入\n任务相关的变更、记录或文件。\n\n## 输出\n按固定结构组织结论，每条结论保留对应的验证证据。\n`,
    );
  }
  // 先让 CLI 建好库表，再按固定节奏回填带时间的记录
  const env = { ...process.env, SKILLHUB_DATA_DIR: join(STATE, 'data'), SKILLHUB_CONFIG_DIR: join(STATE, 'config') };
  for (const [, name, , , open] of SKILLS) {
    spawnSync('node', [cli, 'visibility', name, open ? 'open' : 'closed'], { env, stdio: 'ignore' });
  }
  const db = new DatabaseSync(join(STATE, 'data', 'usage.sqlite'));
  const insert = db.prepare('INSERT INTO usage (skill, outcome, agent, session, problem, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  const now = Date.now();
  const HOUR = 3600_000;
  SKILLS.forEach(([, name, , , , total, partial, failed, recent], i) => {
    for (let n = 0; n < total; n++) {
      // 前 recent 条落在近 7 天，其余散在 8~60 天前；每个技能的最近一次依次错开一小时
      const age = n < recent ? i * HOUR + (n / recent) * 6.5 * 24 * HOUR : (8 + ((n - recent) / (total - recent)) * 52) * 24 * HOUR;
      const outcome = n % 37 === 5 && failed-- > 0 ? 'failed' : n % 13 === 3 && partial-- > 0 ? 'partial' : 'success';
      insert.run(name, outcome, AGENTS[n % 3], `demo-${i}-${n}`, outcome === 'success' ? '' : '示例问题', new Date(now - age).toISOString());
    }
  });
  db.close();
  return env;
}

async function main() {
  const require = createRequire(import.meta.url);
  const { chromium } = require(process.env.PLAYWRIGHT_CORE ?? 'playwright-core');
  const env = seed();
  const server = spawn('node', [cli, 'serve', '--port', String(PORT), '--root', DEMO], { env, stdio: 'ignore' });
  const base = `http://127.0.0.1:${PORT}`;
  try {
    for (let i = 0; i < 120; i++) {
      try {
        if ((await fetch(base)).ok) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 500));
    }
    const browser = await chromium.launch({ channel: 'chrome' });
    const shot = async (theme, viewport, url, prepare, file) => {
      const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, locale: 'zh-CN' });
      await ctx.addInitScript((t) => window.localStorage.setItem('skillhub-theme', t), theme);
      const page = await ctx.newPage();
      await page.goto(base + url);
      await prepare(page);
      await page.waitForTimeout(800);
      await page.screenshot({ path: join(OUT, file) });
      await ctx.close();
    };
    await shot('dark', { width: 1080, height: 705 }, '/?tab=analytics', (p) => p.getByText('调用明细').waitFor(), 'console.png');
    await shot(
      'light',
      { width: 780, height: 683 },
      '/?tab=skills',
      async (p) => {
        await p.getByText('release-brief', { exact: true }).first().click();
        await p.getByText('SKILL.md 源码').waitFor();
      },
      'skill-detail.png',
    );
    await browser.close();
  } finally {
    server.kill();
    rmSync(DEMO, { recursive: true, force: true });
    rmSync(STATE, { recursive: true, force: true });
  }
  console.log(`已写入 ${join(OUT, 'console.png')} 与 ${join(OUT, 'skill-detail.png')}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
