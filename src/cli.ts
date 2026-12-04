#!/usr/bin/env node
import { collectLocalAgentReads } from './local-agent-reads.js';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { collectCodexReads } from './codex-reads.js';
import { agentRead, sessionID } from './agent-read.js';
import { createServer } from 'node:http';
import { auditSkills } from './audit.js';
import { buildGuildExport } from './export.js';
import { publishToGuild } from './publish.js';
import { sendWebControl } from './cli-control.js';
import { runSkillOp, SKILL_OPS } from './skill-cli.js';
import { doctor, scanSkills } from './scan.js';
import { checkCliStatus } from './cli-status.js';
import { buildRelations, currentGithubAccount, publicRepos } from './relations.js';
import { UsageStore, LIFECYCLE_STATUSES, VISIBILITY_STATUSES, type LifecycleStatus, type VisibilityStatus } from './usage.js';
import { buildProfiles } from './profile.js';
import { evaluateSkill, marshalReport, renderEvalText, resolveSkillTarget } from './eval.js';
import { applySkillRegistries } from './origin.js';
import { runOrigin, runScope } from './cli-origin.js';
import { DEFAULT_ALLOWED_DUPLICATES, DEFAULT_EXCLUDES, DEFAULT_ROOTS } from './roots.js';
import type { ScanResult } from './types.js';
import { CORE_HELP, runCore } from './cli-core.js';
import { rootClassifier } from './config.js';
import { renderBump, runBump } from './bump.js';
import { auditSkillVersions, debtJSON, renderDebt } from './debt.js';
import { collectValidateTargets, renderValidate, validateSkill } from './validate.js';

const HELP: string = `skillhub — local Skill hub CLI

Usage:
  skillhub scan [--root <dir>] ... [--json]
  skillhub doctor [--root <dir>] ...
  skillhub audit [--root <dir>] ... [--json]            # 上架前安全与口径冲突门禁（存在阻断返回退出码 1）
  skillhub use <skill> --outcome success|partial|failed [--agent <id>] [--session <id>] [--problem <text>]
  skillhub record-read <skill> [--agent <id>] [--session <id>]
  skillhub reads [--skill <name>] [--session <id>] [--json]
  skillhub run <skill> -- <command> [args...]           # record the actual command outcome
  skillhub stats [--skill <name>] [--json]
  skillhub problems [--skill <name>] [--json]
  skillhub frequency [days] [--skill <name>] [--json]   # 近 N 天频次（默认 7）
  skillhub agents [--skill <name>] [--json]             # 按 agent 聚合使用次数
  skillhub profile [<skill>] [--json]                   # 每个 Skill 的版本+生命周期+使用档案
  skillhub export-guild [--json]                        # 只导出已开放且通过门禁的 Skill，供 Agent Guild 发布
  skillhub publish-guild [--json]                       # 导出并发布到 Agent Guild（需 GUILD_INGEST_TOKEN）
  skillhub snapshot <skill|path> [--out <dir>] [--json] [-l|--list]  # 整改前冻结不可变基线快照
  skillhub snapshot list <skill>                        # 查看某 Skill 的历史快照（含旧 CortexOS 快照）
  skillhub diff <skill|path> [snapshot-id|dir] [--json] # 对比当前与快照：文件增删改 + Token 变化
  skillhub pack <skill|path> [-o|--out <file>] [-f|--overwrite] [--json]  # 确定性 .skill 发布包（publish: never 等门禁拦截）
  skillhub eval <skill-name-or-path> [--json] [--root <dir>] ...  # 评测集静态触发匹配 + 依赖契约（bins/anyBins/env）校验；未通过退出码 1
  skillhub lifecycle <skill> <status> [--note <text>]   # draft|active|deprecated|archived
  skillhub visibility <skill> open|closed [--note <text>] # 本地开源/闭源口径，不改远端仓库
  skillhub origin set <skill> <origin>                 # 来源标记 private|managed:<repo>|opensource:<owner/name>（写侧车）
  skillhub origin list [--json]                       # 列出来源侧车登记
  skillhub origin import [<legacy-file>] [--dry-run]  # 无参数=按真实来源批量登记；给文件=从 CortexOS 旧登记一次性导入
  skillhub scope list [--scope company|personal|unclassified] [--json]
  skillhub scope set <skill> company|personal [--note <text>]
  skillhub scope check <skill>                        # 出口门禁：公司技能/公司痕迹/publish: never 拦下（退出码 1）
  skillhub scope import <legacy-file> [--dry-run]     # 从 CortexOS var/skill-scopes.json 一次性导入
  skillhub status [--json]          # gh/glab CLI 登录状态小灯
  skillhub relations [--json]       # Skill ↔ GitHub/GitLab 仓库关系（自有/第三方/未关联）
  skillhub bump <skill-name-or-path> [patch|minor|major|x.y.z] [--write|-w] [--initial x.y.z] [--json]
                                                        # 升级 SemVer（默认预览，--write 落地）
  skillhub debt [--root <dir>] ... [--json]             # 版本欠账：只算自己维护的，第三方开源豁免
  skillhub validate [skill-dir-or-file|name] [--json]   # 校验 SKILL.md 合规（有阻断错误返回退出码 1）
  skillhub serve [--root <dir>] ... [--port 4319]
  skillhub ui <tab|focus|search|theme|refresh> [value]  # 实时遥控已打开的本地网页
  skillhub help
${CORE_HELP}
Options:
  --root <dir>     skill root (repeatable; default: installed roots, see scan --json scannedRoots)
  --json           JSON output
  --port <n>       web server port (default 4319)
  --outcome <o>    use result: success | partial | failed (required for use)
  --problem <t>    issue description (only for partial/failed)
  --agent <id>     caller agent id
  --session <id>   caller session id
  --skill <name>   filter stats/problems to one skill
  --note <text>    lifecycle reason
  --write, -w      bump: 真正写入 SKILL.md（默认仅预览）
  --initial <v>    bump: 为尚无版本的 Skill 设置初始版本号（如 0.1.0）
  --scope <s>      scope list filter: company | personal | unclassified
  --dry-run        origin/scope import: plan only, no write
  --endpoint <url> Agent Guild ingest endpoint (default: https://agent-team.museav.top/api/ingest/skills)

Notes:
  skillhub is the source of truth for skill management.
  Telemetry lives in local SQLite (SKILLHUB_DATA_DIR to override).
  Snapshots live in $SKILLHUB_DATA_DIR/skill-snapshots; legacy $CORTEXOS_ROOT/var/skill-snapshots is listed read-only.
  origin/scope registries: ~/.config/skillhub/skill-origins.json, skill-scopes.json
  (SKILLHUB_ORIGINS_FILE / SKILLHUB_SCOPES_FILE to override). scan applies both:
  origin = sidecar > frontmatter > private; scope = frontmatter > registry > "".
`;

interface Opts {
  command: string;
  positionals: string[];
  roots: string[];
  json: boolean;
  port: number;
  flags: Record<string, string>;
}

function parseArgs(argv: string[]): Opts {
  const [entry = 'help', ...rest] = argv;
  const command = entry === '_record-read' ? 'record-read' : entry;
  const opts: Opts = { command, positionals: [], roots: [], json: false, port: 4319, flags: {} };
  const valueFlags = new Set(['--root', '--port', '--outcome', '--problem', '--agent', '--session', '--skill', '--note', '--endpoint', '--initial', '--scope']);
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    const eq = arg.indexOf('=');
    if (arg.startsWith('--') && eq > 0 && valueFlags.has(arg.slice(0, eq))) {
      // 兼容 cobra 的 --flag=value 写法（cs 会原样转发参数）
      const key = arg.slice(0, eq);
      const value = arg.slice(eq + 1);
      if (key === '--root') opts.roots.push(value);
      else if (key === '--port') opts.port = Number(value || 4319);
      else opts.flags[key.slice(2)] = value;
    } else if (arg === '--write' || arg === '-w') {
      opts.flags.write = 'true';
    } else if (valueFlags.has(arg)) {
      const value = rest[++i] ?? '';
      if (arg === '--root') opts.roots.push(value);
      else if (arg === '--port') opts.port = Number(value || 4319);
      else opts.flags[arg.slice(2)] = value;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (!arg.startsWith('-')) {
      opts.positionals.push(arg);
    } else if (arg.startsWith('--')) {
      opts.flags[arg.slice(2)] = 'true';
    }
  }
  return opts;
}

async function loadResult(roots: string[], explicitSkill?: string): Promise<ScanResult> {
  return applySkillRegistries(await scanSkills({
    roots: roots.length ? roots : DEFAULT_ROOTS,
    explicitSkill,
    excludePrefixes: DEFAULT_EXCLUDES,
    allowedDuplicates: DEFAULT_ALLOWED_DUPLICATES,
  }));
}

function renderText(result: ScanResult): string {
  const byCategory = new Map<string, number>();
  const origins = new Map<string, number>();
  for (const s of result.skills) {
    byCategory.set(s.category, (byCategory.get(s.category) ?? 0) + 1);
    origins.set(s.origin, (origins.get(s.origin) ?? 0) + 1);
  }
  return [
    `skills: ${result.count}`,
    `broken: ${result.broken.length}`,
    `duplicates: ${result.duplicates.length}`,
    `excluded: ${result.excluded.length}`,
    `categories: ${[...byCategory.entries()].map(([k, v]) => `${k}=${v}`).join(', ')}`,
    `origins: ${[...origins.entries()].map(([k, v]) => `${k}=${v}`).join(', ')}`,
  ].join('\n');
}

async function serve(opts: Opts): Promise<void> {
  const { createHandler } = await import('./web.js');
  const roots = opts.roots.length ? opts.roots : DEFAULT_ROOTS;
  const handler = await createHandler(roots);
  const server = createServer(handler);
  server.listen(opts.port, '127.0.0.1', () => {
    console.log(`skillhub web: http://127.0.0.1:${opts.port}`);
  });
}

async function main(): Promise<void> {
  const [command, name, separator, program, ...args] = process.argv.slice(2);
  if (SKILL_OPS.has(command)) {
    process.exitCode = await runSkillOp(command, process.argv.slice(3));
    return;
  }
  if (command === 'run') {
    if (!name || separator !== '--' || !program) throw new Error('usage: skillhub run <skill> -- <command> [args...]');
    const child = spawnSync(program, args, { stdio: 'inherit' });
    if (child.error) throw child.error;
    const outcome = child.status === 0 ? 'success' : 'failed';
    process.exitCode = child.status ?? 1;
    try {
      const store = new UsageStore();
      try {
        store.record({ skill: name, outcome, agent: process.env.SKILLHUB_AGENT ?? '', session: sessionID() });
      } finally {
        store.close();
      }
    } catch {
      process.stderr.write('SkillHub could not save the execution result.\n');
      return;
    }
    await sendWebControl(4319, { action: 'refresh', message: `执行结果：${name} (${outcome})` });
    return;
  }
  if (command === '_hook') {
    const event = agentRead(JSON.parse(readFileSync(0, 'utf8')), name);
    if (!event) return;
    const store = new UsageStore();
    try { store.recordRead(event); } finally { store.close(); }
    return;
  }
  if (command && await runCore(command, process.argv.slice(3))) return;
  const opts = parseArgs(process.argv.slice(2));
  if (opts.command === 'help' || opts.command === '--help' || opts.command === '-h') {
    process.stdout.write(HELP);
    return;
  }
  if (opts.command === 'scan') {
    const result = await loadResult(opts.roots);
    process.stdout.write(opts.json ? `${JSON.stringify(result, null, 2)}\n` : `${renderText(result)}\n`);
    return;
  }
  if (opts.command === 'doctor') {
    const result = await loadResult(opts.roots);
    const report = doctor(result);
    const lines = [report.ok ? 'ok' : 'problems', ...report.problems.map(p => `- ${p}`)];
    // 有意同名不是问题，但必须看得见：单独一段，不混进 problems。
    if (report.notes.length) lines.push('', ...report.notes.map(n => `~ ${n}`));
    process.stdout.write(`${lines.join('\n')}\n`);
    process.exitCode = report.ok ? 0 : 1;
    return;
  }
  if (opts.command === 'audit') {
    const result = await loadResult(opts.roots);
    const store = new UsageStore();
    try {
      const profiles = buildProfiles(result.skills, store);
      const profileMap = new Map(profiles.map(p => [p.name, p]));
      const account = await currentGithubAccount();
      const pub = account ? await publicRepos(account) : null;
      const relations = await buildRelations(result.skills, account ?? '', pub ?? undefined);
      const relationMap = new Map(relations.map(r => [r.skill, r]));
      const report = auditSkills(result.skills.map(s => ({
        name: s.name,
        description: s.description,
        version: s.version,
        origin: s.origin,
        path: s.path,
        publish: s.publish,
        visibility: profileMap.get(s.name)?.visibility ?? (s.origin.startsWith('opensource:') ? 'open' : 'closed'),
        relation: relationMap.get(s.name)?.relation ?? 'unlinked',
      })), result.duplicates);
      if (opts.json) {
        process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      } else {
        process.stdout.write(`${report.ok ? 'ok' : 'blocked'} (errors=${report.errorCount}, warnings=${report.warnCount})\n`);
        for (const f of report.findings) {
          process.stdout.write(`- [${f.severity}] ${f.skill} (${f.rule}): ${f.message}\n`);
        }
      }
      process.exitCode = report.ok ? 0 : 1;
    } finally {
      store.close();
    }
    return;
  }
  if (opts.command === 'eval') {
    // 与 `cs skill eval` 兼容：恰好一个位置参数，--json 输出报告；未通过/出错退出 1。
    try {
      if (opts.positionals.length !== 1) throw new Error(`accepts 1 arg(s), received ${opts.positionals.length}`);
      const target = opts.positionals[0];
      const { skillDir, name } = await resolveSkillTarget(target, async (wanted) => {
        const result = await loadResult(opts.roots, wanted);
        return result.skills.find((s) => s.name === wanted)?.path ?? null;
      });
      let report;
      try {
        report = evaluateSkill(skillDir);
      } catch (err) {
        throw new Error(`执行评测失败: ${(err as Error).message}`);
      }
      process.stdout.write(opts.json ? `${marshalReport(report)}\n` : renderEvalText(report, name));
      if (!report.passed) throw new Error('评测未通过');
    } catch (err) {
      process.stderr.write(`Error: ${(err as Error).message}\n`);
      process.exitCode = 1;
    }
    return;
  }
  if (opts.command === 'ui') {
    const [sub, value = ''] = opts.positionals;
    if (!sub) throw new Error('usage: skillhub ui <tab|focus|search|theme|refresh> [value]');
    let payload: Record<string, unknown>;
    if (sub === 'tab') {
      if (!['skills', 'analytics', 'relations', 'doctor'].includes(value)) {
        throw new Error('expected tab: skills | analytics | relations | doctor');
      }
      payload = { action: 'tab', tab: value, message: `切换到 ${value}` };
    } else if (sub === 'focus') {
      if (!value) throw new Error('usage: skillhub ui focus <skill>');
      payload = { action: 'focus', skill: value, message: `聚焦 ${value}` };
    } else if (sub === 'search') {
      payload = { action: 'filter', query: value, message: value ? `搜索「${value}」` : '清空搜索' };
    } else if (sub === 'theme') {
      if (!['dark', 'light'].includes(value)) throw new Error('expected theme: dark | light');
      payload = { action: 'theme', theme: value, message: `切换主题：${value}` };
    } else if (sub === 'refresh') {
      payload = { action: 'refresh', message: 'CLI 触发全量刷新' };
    } else {
      throw new Error(`unknown ui action: ${sub}`);
    }
    const clients = await sendWebControl(opts.port, payload, true);
    process.stdout.write(`sent: ui ${sub}${value ? ` ${value}` : ''} (active tabs: ${clients})\n`);
    return;
  }
  if (opts.command === 'use') {
    const skill = opts.positionals[0];
    const outcome = opts.flags.outcome;
    if (!skill || !outcome) throw new Error('usage: skillhub use <skill> --outcome success|partial|failed');
    const store = new UsageStore();
    try {
      store.record({ skill, outcome: outcome as 'success' | 'partial' | 'failed', agent: opts.flags.agent, session: opts.flags.session, problem: opts.flags.problem });
      process.stdout.write(`recorded: ${skill} ${outcome}\n`);
    } finally {
      store.close();
    }
    await sendWebControl(opts.port, { action: 'refresh', message: `记录调用：${skill} (${outcome})` });
    return;
  }
  if (opts.command === 'reads' || opts.command === 'record-read') {
    const store = new UsageStore();
    try {
      if (opts.command === 'record-read') {
        store.recordRead({ skill: opts.positionals[0], agent: opts.flags.agent ?? '', session: opts.flags.session ?? '', source: 'cli' });
      } else {
        collectCodexReads(store);
        collectLocalAgentReads(store);
        const rows = store.reads(opts.flags.skill, opts.flags.session);
        process.stdout.write(opts.json ? JSON.stringify(rows, null, 2) + '\n' :
          rows.map(r => [r.created_at, r.skill, r.source, r.agent, r.session].join('\t')).join('\n') + '\n');
      }
    } finally { store.close(); }
    return;
  }
  if (opts.command === 'stats') {
    const store = new UsageStore();
    try {
      const rows = store.stats(opts.flags.skill);
      process.stdout.write(opts.json ? `${JSON.stringify(rows, null, 2)}\n` : `${rows.map(r => `${r.skill}: ${r.uses} uses, ${(r.success_rate * 100).toFixed(1)}% success`).join('\n') || 'no usage recorded'}\n`);
    } finally {
      store.close();
    }
    return;
  }
  if (opts.command === 'problems') {
    const store = new UsageStore();
    try {
      const rows = store.problems(opts.flags.skill);
      process.stdout.write(opts.json ? `${JSON.stringify(rows, null, 2)}\n` : `${rows.map(r => `${r.skill}: ${r.problem}`).join('\n') || 'no problems recorded'}\n`);
    } finally {
      store.close();
    }
    return;
  }
  if (opts.command === 'frequency') {
    const days = Number(opts.positionals[0] || 7);
    const store = new UsageStore();
    try {
      const rows = store.frequency(days, opts.flags.skill);
      process.stdout.write(opts.json ? `${JSON.stringify(rows, null, 2)}\n` : `${rows.map(r => `${r.skill}: ${r.uses} uses / ${days}d (${r.agents} agents)`).join('\n') || `no usage in last ${days}d`}\n`);
    } finally { store.close(); }
    return;
  }
  if (opts.command === 'agents') {
    const store = new UsageStore();
    try {
      const rows = store.agents(opts.flags.skill);
      process.stdout.write(opts.json ? `${JSON.stringify(rows, null, 2)}\n` : `${rows.map(r => `${r.skill} ← ${r.agent}: ${r.uses}`).join('\n') || 'no agent usage recorded'}\n`);
    } finally { store.close(); }
    return;
  }
  if (opts.command === 'lifecycle') {
    const [skill, status] = opts.positionals;
    if (!skill || !status) throw new Error('usage: skillhub lifecycle <skill> <status> [--note <text>]');
    if (!LIFECYCLE_STATUSES.includes(status as LifecycleStatus)) throw new Error(`bad status: ${status} (expected ${LIFECYCLE_STATUSES.join('|')})`);
    const store = new UsageStore();
    try {
      const row = store.setLifecycle(skill, status as LifecycleStatus, opts.flags.note ?? '');
      process.stdout.write(`${row.skill}: ${row.status}${row.note ? ` (${row.note})` : ''}\n`);
    } finally { store.close(); }
    return;
  }
  if (opts.command === 'visibility') {
    const [skill, status] = opts.positionals;
    if (!skill || !status) throw new Error('usage: skillhub visibility <skill> open|closed [--note <text>]');
    if (!VISIBILITY_STATUSES.includes(status as VisibilityStatus)) throw new Error(`bad status: ${status} (expected ${VISIBILITY_STATUSES.join('|')})`);
    const store = new UsageStore();
    try {
      const row = store.setVisibility(skill, status as VisibilityStatus, opts.flags.note ?? '');
      process.stdout.write(`${row.skill}: ${row.status}${row.note ? ` (${row.note})` : ''}\n`);
    } finally { store.close(); }
    return;
  }
  if (opts.command === 'profile') {
    const result = await loadResult(opts.roots, opts.positionals[0] ?? opts.flags.skill);
    const store = new UsageStore();
    try {
      let profiles = buildProfiles(result.skills, store);
      if (opts.flags.skill) profiles = profiles.filter(p => p.name === opts.flags.skill || p.name.includes(opts.flags.skill));
      if (opts.positionals[0]) profiles = profiles.filter(p => p.name === opts.positionals[0] || p.name.includes(opts.positionals[0]));
      if (opts.json) {
        process.stdout.write(`${JSON.stringify(profiles, null, 2)}\n`);
      } else {
        process.stdout.write(`${profiles.map(p => `${p.name}@${p.version ?? '?'} [${p.lifecycle}/${p.visibility}] uses=${p.total_uses} 7d=${p.uses_7d} 30d=${p.uses_30d} agents=${p.unique_agents}`).join('\n')}\n`);
      }
    } finally { store.close(); }
    return;
  }
  if (opts.command === 'export-guild' || opts.command === 'publish-guild') {
    const result = await loadResult(opts.roots);
    const store = new UsageStore();
    try {
      const profiles = buildProfiles(result.skills, store);
      const profileMap = new Map(profiles.map((p) => [p.name, p]));
      const account = await currentGithubAccount();
      const pub = account ? await publicRepos(account) : null;
      const relations = await buildRelations(result.skills, account ?? '', pub ?? undefined);
      const relationMap = new Map(relations.map((r) => [r.skill, r]));
      const report = auditSkills(result.skills.map(s => ({
        name: s.name,
        description: s.description,
        version: s.version,
        origin: s.origin,
        path: s.path,
        publish: s.publish,
        visibility: profileMap.get(s.name)?.visibility ?? (s.origin.startsWith('opensource:') ? 'open' : 'closed'),
        relation: relationMap.get(s.name)?.relation ?? 'unlinked',
      })), result.duplicates);
      if (!report.ok) {
        process.stderr.write('SkillHub audit 有阻断项，拒绝导出。先跑 skillhub audit --json。\n');
        process.exitCode = 1;
        return;
      }
      const exported = buildGuildExport(result.skills, profiles, report, 'public');
      if (opts.command === 'publish-guild') {
        const token = process.env.GUILD_INGEST_TOKEN ?? '';
        const endpoint = opts.flags.endpoint ?? 'https://agent-team.museav.top/api/ingest/skills';
        const published = await publishToGuild(exported, token, endpoint, 'public');
        process.stdout.write(`${JSON.stringify({ export: exported, publish: published }, null, 2)}\n`);
        return;
      }
      if (opts.json) {
        process.stdout.write(`${JSON.stringify(exported, null, 2)}\n`);
      } else {
        for (const s of exported.exported) process.stdout.write(`${s.slug}\t${s.version}\t${s.license}\n`);
        for (const b of exported.blocked) process.stderr.write(`blocked ${b.skill}: ${b.reason}\n`);
      }
      process.exitCode = exported.ok ? 0 : 1;
    } finally {
      store.close();
    }
    return;
  }
  if (opts.command === 'relations') {
    const result = await loadResult(opts.roots);
    const account = await currentGithubAccount();
    const pub = account ? await publicRepos(account) : null;
    const relations = await buildRelations(result.skills, account ?? '', pub ?? undefined);
    if (opts.json) {
      process.stdout.write(`${JSON.stringify({ account, relations }, null, 2)}\n`);
    } else {
      const groups = { 'own-public': [], 'own-private': [], 'third-party': [], unlinked: [] } as Record<string, typeof relations>;
      for (const r of relations) groups[r.relation].push(r);
      process.stdout.write(`GitHub 账户: ${account ?? 'unknown'} · 公开仓 ${pub?.size ?? 'unknown'}\n自有开源 ${groups['own-public'].length} · 自有私有 ${groups['own-private'].length} · 第三方 ${groups['third-party'].length} · 未关联 ${groups.unlinked.length}\n`);
      for (const [label, rows] of Object.entries(groups)) {
        if (!rows.length) continue;
        process.stdout.write(`\n[${label}]\n${rows.slice(0, 20).map(r => `  ${r.skill} → ${r.repo?.url ?? '—'} (${r.via ?? 'none'})`).join('\n')}\n`);
      }
    }
    return;
  }
  if (opts.command === 'status') {
    const status = checkCliStatus();
    if (opts.json) {
      process.stdout.write(`${JSON.stringify(status, null, 2)}\n`);
    } else {
      process.stdout.write(`${status.map(c => `${c.light} ${c.cli}: ${c.hosts.map(h => `${h.light} ${h.host}${h.user ? ` (${h.user})` : ''}`).join(', ') || c.detail}`).join('\n')}\n`);
    }
    return;
  }
  if (opts.command === 'bump') {
    const [target, bumpArg] = opts.positionals;
    if (!target || opts.positionals.length > 2) {
      return usageError('usage: skillhub bump <skill-name-or-path> [patch|minor|major|x.y.z] [--write] [--initial x.y.z] [--json]');
    }
    await cliErrors(async () => {
      const result = await runBump(target, bumpArg, { write: opts.flags.write === 'true', initial: opts.flags.initial, roots: opts.roots });
      process.stdout.write(opts.json ? `${JSON.stringify(result, null, 2)}\n` : renderBump(result));
    });
    return;
  }
  if (opts.command === 'debt') {
    const result = await loadResult(opts.roots);
    // 显式 --root 时全部按自维护算（与 cs 一致）；默认只对登记根算欠账，运行时目录里的副本单列。
    const cls = opts.roots.length ? undefined : rootClassifier();
    const audit = auditSkillVersions(result.skills, undefined, cls && ((s) => cls(s.path ?? '')));
    process.stdout.write(opts.json ? `${JSON.stringify(debtJSON(audit))}\n` : renderDebt(audit));
    return;
  }
  if (opts.command === 'validate') {
    if (opts.positionals.length > 1) return usageError('usage: skillhub validate [skill-dir-or-file|name] [--json]');
    await cliErrors(async () => {
      const files = await collectValidateTargets(opts.positionals[0] ?? '.', opts.roots);
      const results = files.map(validateSkill);
      if (opts.json) process.stdout.write(`${JSON.stringify(results, null, 2)}\n`);
      else for (const r of results) process.stdout.write(renderValidate(r));
      if (results.some((r) => r.errors.length > 0)) throw new Error('发现阻断性 Skill 错误');
    });
    return;
  }
  if (opts.command === 'origin') {
    await runOrigin(opts, () => loadResult(opts.roots));
    return;
  }
  if (opts.command === 'scope') {
    await runScope(opts, () => loadResult(opts.roots));
    return;
  }
  if (opts.command === 'serve') {
    await serve(opts);
    return;
  }
  process.stderr.write(`unknown command: ${opts.command}\n${HELP}`);
  process.exitCode = 2;
}

function usageError(message: string): void {
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
}

/** 业务错误只打一行 `Error: ...` 并以 1 退出（与 cs 的 cobra 行为一致），不吐堆栈。 */
async function cliErrors(fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
  } catch (error) {
    process.stderr.write(`Error: ${(error as Error).message}\n`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  process.stderr.write(`${(error as Error).stack ?? error}\n`);
  process.exitCode = 1;
});
