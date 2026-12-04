/**
 * 按 git 仓聚合 skill 根：update（快进同步）与 progress（进度看板）共用。
 * 2026-12-04 归集（webkubor/skillhub#7）：此前 skill-autoupdate 脚本自己写死一份仓库列表，
 * 和 CortexOS 根清单不同步（漏了 dev-skills、product-skills，还留着已并仓的旧仓名）。
 * 现在仓库列表直接由根清单推出：每个根往上找 git 顶层，去重。
 */
import { runSync, type SyncReport } from './sync.js';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { loadRoots } from './config.js';
import { parseManifestFromPath, validateManifest } from './contract.js';
import { discoverInstallable } from './install.js';

function git(cwd: string, args: string[], timeout = 30_000): { ok: boolean; out: string } {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout });
  return { ok: r.status === 0, out: (r.stdout ?? '').trim() };
}

export interface SkillRepo { repo: string; name: string; roots: string[]; thirdParty: boolean }

export function skillRepos(info = loadRoots()): SkillRepo[] {
  const byTop = new Map<string, SkillRepo>();
  const add = (root: string, thirdParty: boolean) => {
    const top = git(root, ['rev-parse', '--show-toplevel']);
    const repo = top.ok && top.out ? top.out : root;
    const cur = byTop.get(repo) ?? { repo, name: basename(repo), roots: [], thirdParty };
    cur.roots.push(root);
    byTop.set(repo, cur);
  };
  for (const r of info.source) add(r, false);
  for (const r of info.thirdParty) add(r, true);
  return [...byTop.values()];
}

function dataDir(): string {
  return process.env.SKILLHUB_DATA_DIR ?? join(process.env.HOME ?? homedir(), '.local', 'state', 'skillhub');
}

export interface UpdateReport { updatedAt: string; updated: string[]; skipped: string[]; errors: string[]; sync?: SyncReport }

/**
 * 只做快进：本地有未推送提交、有未提交改动、不是 git 仓都跳过留给人处理，绝不覆盖。
 * 结果写 <data>/autoupdate-last.json，有变化时追加 <data>/autoupdate.log。
 */
export function runUpdate(opts: { dryRun?: boolean; noSync?: boolean; log?: (s: string) => void } = {}): UpdateReport {
  const log = opts.log ?? (() => {});
  const report: UpdateReport = { updatedAt: new Date().toISOString(), updated: [], skipped: [], errors: [] };
  for (const r of skillRepos()) {
    if (!existsSync(join(r.repo, '.git'))) { report.skipped.push(`${r.name} (不是 git 仓)`); continue; }
    const branch = git(r.repo, ['rev-parse', '--abbrev-ref', 'HEAD']).out || 'main';
    const upstream = git(r.repo, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
    if (!upstream.ok) { report.skipped.push(`${r.name} (${branch} 没有上游分支)`); continue; }
    // 远端名读 branch.<b>.remote：远端名可能含 '/'，上游也可能是本地分支（remote = .）。
    const remote = git(r.repo, ['config', `branch.${branch}.remote`]).out || 'origin';
    if (remote !== '.' && !git(r.repo, ['fetch', '--quiet', remote], 60_000).ok) { report.errors.push(`${r.name} (fetch 失败：网络或远端不可达)`); continue; }
    const head = git(r.repo, ['rev-parse', 'HEAD']).out;
    const remoteSha = git(r.repo, ['rev-parse', '@{u}']).out;
    if (!remoteSha || remoteSha === head) continue;
    const ahead = git(r.repo, ['rev-list', '--count', '@{u}..HEAD']).out;
    if (ahead !== '0') { report.skipped.push(`${r.name} (本地有 ${ahead} 个未推送提交，拒绝快进)`); continue; }
    if (git(r.repo, ['status', '--porcelain', '--untracked-files=no']).out) { report.skipped.push(`${r.name} (有未提交改动，拒绝快进)`); continue; }
    if (opts.dryRun) { report.updated.push(`${r.name} 可快进 ${head.slice(0, 7)}->${remoteSha.slice(0, 7)} (dry-run)`); continue; }
    if (!git(r.repo, ['merge', '--ff-only', '@{u}']).ok) { report.errors.push(`${r.name} (快进失败)`); continue; }
    report.updated.push(`${r.name} ${head.slice(0, 7)}->${remoteSha.slice(0, 7)}`);
  }
  for (const l of report.updated) log(`  ✓ ${l}`);
  for (const l of report.skipped) log(`  ⚠ ${l}`);
  for (const l of report.errors) log(`  ✖ ${l}`);
  // 个人配置（origins/scopes/…）跨机同步搭同一个循环；未启用时只记一笔，不算失败。
  if (!opts.noSync) {
    report.sync = runSync({ dryRun: opts.dryRun });
    if (report.sync.status === 'conflict' || report.sync.status === 'error') report.errors.push(`配置同步 ${report.sync.status}：${report.sync.message ?? ''}`);
    if (report.sync.status !== 'not-configured') log(`  ⇅ 配置同步 ${report.sync.status}${report.sync.pushed ? '（已推送）' : ''}${report.sync.pulled ? '（已拉取）' : ''}`);
  }
  if (!opts.dryRun) {
    const dir = dataDir();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'autoupdate-last.json'), JSON.stringify(report, null, 2) + '\n');
    if (report.updated.length || report.skipped.length || report.errors.length) {
      appendFileSync(join(dir, 'autoupdate.log'), [`=== skillhub update ${report.updatedAt} ===`, ...report.updated.map((l) => `  ✓ ${l}`), ...report.skipped.map((l) => `  ⚠ ${l}`), ...report.errors.map((l) => `  ✖ ${l}`), ''].join('\n'));
    }
  }
  return report;
}

export interface RepoProgress {
  repo: string;
  name: string;
  thirdParty: boolean;
  branch: string;
  head: string;
  tag: string;
  ahead: number | null;
  behind: number | null;
  dirty: number;
  skills: Array<{ name: string; version: string; issues: string[] }>;
  /** 仓 tag 与 skill version 不一致（一仓一 skill 时对比该 skill；多 skill 仓对比最高版本） */
  tagMismatch: boolean;
  debt: number;
  lastUpdate: string;
}

function semverKey(v: string): number[] {
  const m = v.match(/^(\d+)\.(\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [-1, -1, -1];
}

export function repoProgress(opts: { fetch?: boolean } = {}): { generatedAt: string; repos: RepoProgress[]; lastUpdate: UpdateReport | null } {
  const repos: RepoProgress[] = [];
  for (const r of skillRepos()) {
    const isGit = existsSync(join(r.repo, '.git'));
    if (isGit && opts.fetch) git(r.repo, ['fetch', '--quiet', '--tags'], 60_000);
    const counts = isGit ? git(r.repo, ['rev-list', '--left-right', '--count', 'HEAD...@{u}']) : { ok: false, out: '' };
    const [ahead, behind] = counts.ok ? counts.out.split(/\s+/).map(Number) : [null, null];
    const skills = discoverInstallable(r.roots).map((s) => {
      try {
        const m = parseManifestFromPath(join(s.dir, 'SKILL.md'));
        return { name: s.name, version: m.version, issues: r.thirdParty ? [] : validateManifest(m) };
      } catch (e) {
        return { name: s.name, version: '', issues: r.thirdParty ? [] : [(e as Error).message] };
      }
    });
    const tag = isGit ? git(r.repo, ['describe', '--tags', '--abbrev=0']).out : '';
    const versions = skills.map((s) => s.version).filter(Boolean).sort((a, b) => {
      const ka = semverKey(a), kb = semverKey(b);
      return kb[0] - ka[0] || kb[1] - ka[1] || kb[2] - ka[2];
    });
    const top = versions[0] ?? '';
    repos.push({
      repo: r.repo,
      name: r.name,
      thirdParty: r.thirdParty,
      branch: isGit ? git(r.repo, ['rev-parse', '--abbrev-ref', 'HEAD']).out : '',
      head: isGit ? git(r.repo, ['rev-parse', '--short', 'HEAD']).out : '',
      tag,
      ahead,
      behind,
      dirty: isGit ? git(r.repo, ['status', '--porcelain']).out.split('\n').filter(Boolean).length : 0,
      skills,
      tagMismatch: !r.thirdParty && skills.length === 1 && !!tag && !!top && tag.replace(/^v/, '') !== top,
      debt: skills.filter((s) => s.issues.length).length,
      lastUpdate: isGit ? git(r.repo, ['log', '-1', '--format=%cs']).out : '',
    });
  }
  let lastUpdate: UpdateReport | null = null;
  try { lastUpdate = JSON.parse(readFileSync(join(dataDir(), 'autoupdate-last.json'), 'utf8')); } catch { /* 还没跑过 */ }
  return { generatedAt: new Date().toISOString(), repos, lastUpdate };
}

export function renderProgress(p: ReturnType<typeof repoProgress>): string {
  const own = p.repos.filter((r) => !r.thirdParty);
  const third = p.repos.filter((r) => r.thirdParty);
  const skillCount = own.reduce((n, r) => n + r.skills.length, 0);
  const debt = own.reduce((n, r) => n + r.debt, 0);
  const lines = [`skill 进度：自维护 ${own.length} 仓 / ${skillCount} 个 skill，契约欠账 ${debt}；第三方 ${third.length} 仓`];
  const row = (r: RepoProgress) => {
    const sync = r.ahead == null ? '无上游' : `↑${r.ahead} ↓${r.behind}`;
    const flags = [r.dirty ? `未提交 ${r.dirty}` : '', r.tagMismatch ? 'tag≠version' : '', r.debt ? `欠账 ${r.debt}` : ''].filter(Boolean).join(' ');
    const ver = r.skills.length === 1 ? r.skills[0].version || '—' : `${r.skills.length} skills`;
    return `  ${r.name.padEnd(28)} ${ver.padEnd(10)} tag ${(r.tag || '—').padEnd(9)} ${sync.padEnd(9)} ${r.lastUpdate} ${flags}`;
  };
  lines.push('', '自维护：', ...own.map(row));
  if (third.length) lines.push('', '第三方（只跟上游）：', ...third.map(row));
  for (const r of own.filter((x) => x.debt)) {
    for (const s of r.skills.filter((x) => x.issues.length)) lines.push(`  · ${r.name}/${s.name}: ${s.issues.join('；')}`);
  }
  if (p.lastUpdate) lines.push('', `上次 update：${p.lastUpdate.updatedAt}，快进 ${p.lastUpdate.updated.length}、跳过 ${p.lastUpdate.skipped.length}、失败 ${p.lastUpdate.errors.length}`);
  return lines.join('\n') + '\n';
}
