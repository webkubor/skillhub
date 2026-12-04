/**
 * 个人配置跨机同步（webkubor/skillhub#7 收尾）。
 *
 * ~/.config/skillhub 本身做成一个 git 仓，推到 owner 自己的私有远端。只同步白名单：
 *   skill-origins.json / skill-scopes.json / company-traces.txt / explicit-skills.txt
 * roots.txt、roots-third-party.txt 是本机目录布局（绝对路径），每台机器各自维护，不同步。
 *
 * 合并不靠 git 的逐行合并：两台机器同时追加登记会撞相邻行。这里注册一个三方合并驱动，
 * 按条目合并（origins 按 key、scopes 按 name、txt 按行集合），只有同一条目两边改得不一样才算冲突；
 * 冲突时中止合并、保留本机文件、退出非零，绝不强推、不覆盖远端。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { configDir } from './config.js';

export const SYNC_FILES = ['skill-origins.json', 'skill-scopes.json', 'company-traces.txt', 'explicit-skills.txt'];
const BRANCH = 'main';

const GITIGNORE = [
  '# skillhub sync：白名单。roots*.txt 是本机目录布局，不同步。',
  '*',
  '!.gitignore',
  '!.gitattributes',
  ...SYNC_FILES.map((f) => `!${f}`),
  '',
].join('\n');

const GITATTRIBUTES = SYNC_FILES.map((f) => `${f} merge=skillhub`).join('\n') + '\n';

export interface SyncReport {
  status: 'not-configured' | 'local-only' | 'ok' | 'conflict' | 'error';
  committed: boolean;
  pulled: boolean;
  pushed: boolean;
  conflicts: string[];
  message?: string;
}

function git(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}, timeout = 60_000) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout, env: { ...process.env, ...env } });
  return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
}

/** 没配 git 身份的机器（新服务器）也要能提交，用本机名兜底。 */
function identity(dir: string): string[] {
  if (git(dir, ['config', 'user.email']).out) return [];
  return ['-c', 'user.name=skillhub', '-c', `user.email=skillhub@${hostname()}`];
}

/** 驱动命令写进本仓 .git/config（不入库）；每次同步都刷新，skillhub 装到别处也跟得上。 */
function registerDriver(dir: string): void {
  const cli = process.argv[1];
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  git(dir, ['config', 'merge.skillhub.name', 'skillhub 按条目三方合并']);
  git(dir, ['config', 'merge.skillhub.driver', `${q(process.execPath)} ${q(cli)} sync merge-driver %O %A %B %P`]);
}

function commitLocal(dir: string): boolean {
  git(dir, ['add', '-A']);
  if (git(dir, ['diff', '--cached', '--quiet']).ok) return false;
  const r = git(dir, [...identity(dir), 'commit', '-q', '-m', `sync: ${hostname()} ${new Date().toISOString()}`]);
  if (!r.ok) throw new Error(`提交本机改动失败：${r.err}`);
  return true;
}

function remoteHasBranch(dir: string): boolean {
  return git(dir, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${BRANCH}`]).ok;
}

function conflictedFiles(dir: string): string[] {
  return git(dir, ['diff', '--name-only', '--diff-filter=U']).out.split('\n').filter(Boolean);
}

function mergeRemote(dir: string, report: SyncReport, extra: string[] = [], env: NodeJS.ProcessEnv = {}): boolean {
  const before = git(dir, ['rev-parse', 'HEAD']).out;
  const r = git(dir, [...identity(dir), 'merge', '--no-edit', ...extra, `origin/${BRANCH}`], env);
  if (!r.ok) {
    report.conflicts = conflictedFiles(dir);
    git(dir, ['merge', '--abort']);
    report.status = 'conflict';
    report.message = `与远端合并冲突（${report.conflicts.join(', ') || '未知文件'}）：已中止合并，本机文件保持原样。${r.err.split('\n').filter((l) => l.startsWith('skillhub')).join('；')}`;
    return false;
  }
  report.pulled = git(dir, ['rev-parse', 'HEAD']).out !== before;
  return true;
}

function push(dir: string, report: SyncReport): void {
  const ahead = remoteHasBranch(dir) ? git(dir, ['rev-list', '--count', `origin/${BRANCH}..HEAD`]).out : '1';
  if (ahead === '0') return;
  const r = git(dir, ['push', '-q', '-u', 'origin', `HEAD:${BRANCH}`]);
  if (!r.ok) throw new Error(`推送失败（不会强推）：${r.err}`);
  report.pushed = true;
}

export function isSyncConfigured(dir = configDir()): boolean {
  return existsSync(join(dir, '.git'));
}

/** 提交本机改动 → 拉远端按条目合并 → 推回。冲突时中止，不动远端。 */
export function runSync(opts: { dryRun?: boolean } = {}): SyncReport {
  const dir = configDir();
  const report: SyncReport = { status: 'ok', committed: false, pulled: false, pushed: false, conflicts: [] };
  if (!isSyncConfigured(dir)) {
    return { ...report, status: 'not-configured', message: `未启用跨机同步：skillhub sync init <私有远端 git 地址>` };
  }
  try {
    registerDriver(dir);
    const hasRemote = git(dir, ['remote', 'get-url', 'origin']).ok;
    if (opts.dryRun) {
      const changed = git(dir, ['status', '--porcelain']).out;
      return { ...report, status: hasRemote ? 'ok' : 'local-only', message: changed ? `本机待提交：\n${changed}` : '本机无待提交改动' };
    }
    report.committed = commitLocal(dir);
    if (!hasRemote) return { ...report, status: 'local-only', message: '没有远端 origin，只做了本机提交' };
    const f = git(dir, ['fetch', '-q', 'origin']);
    if (!f.ok) throw new Error(`fetch 失败：${f.err}`);
    if (remoteHasBranch(dir) && !mergeRemote(dir, report)) return report;
    push(dir, report);
    return report;
  } catch (e) {
    return { ...report, status: 'error', message: (e as Error).message };
  }
}

/**
 * 首次接入：把本机目录变成同步仓并接上远端。
 * 远端已有内容（第二台机器）时，先把本机现有文件备份，再按条目合并：两边都有的同一条目以远端为准，
 * 本机独有的条目保留并推上去。远端是空仓（第一台机器）就直接推本机内容。
 */
export function runSyncInit(remote: string): SyncReport & { backup?: string } {
  const dir = configDir();
  if (!remote) throw new Error('用法：skillhub sync init <私有远端 git 地址>');
  if (isSyncConfigured(dir)) throw new Error(`${dir} 已经是同步仓；改远端用 git -C ${dir} remote set-url origin <url>`);
  mkdirSync(dir, { recursive: true });
  const backup = join(dir, `.sync-backup-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  const present = SYNC_FILES.filter((f) => existsSync(join(dir, f)));
  if (present.length) {
    mkdirSync(backup, { recursive: true });
    for (const f of present) copyFileSync(join(dir, f), join(backup, f));
  }
  const init = git(dir, ['init', '-q', '-b', BRANCH]);
  if (!init.ok) throw new Error(`git init 失败：${init.err}`);
  writeFileSync(join(dir, '.gitignore'), GITIGNORE);
  writeFileSync(join(dir, '.gitattributes'), GITATTRIBUTES);
  git(dir, ['remote', 'add', 'origin', remote]);
  registerDriver(dir);
  const report: SyncReport & { backup?: string } = { status: 'ok', committed: false, pulled: false, pushed: false, conflicts: [], backup: present.length ? backup : undefined };
  report.committed = commitLocal(dir);
  const f = git(dir, ['fetch', '-q', 'origin']);
  if (!f.ok) throw new Error(`fetch 远端失败（仓库地址或权限？）：${f.err}`);
  if (remoteHasBranch(dir) && !mergeRemote(dir, report, ['--allow-unrelated-histories'], { SKILLHUB_MERGE_PREFER: 'theirs' })) return report;
  push(dir, report);
  return report;
}

// ---------- 三方合并驱动 ----------

type Rec = Record<string, unknown>;
const canon = (v: unknown): string => JSON.stringify(v, (_k, val) =>
  val && typeof val === 'object' && !Array.isArray(val) ? Object.fromEntries(Object.entries(val as Rec).sort(([a], [b]) => a.localeCompare(b))) : val);
const same = (a: unknown, b: unknown) => canon(a) === canon(b);

/** 按 key 三方合并。prefer=theirs 时同 key 两边冲突取远端（首次接入用）。 */
export function merge3(o: Rec, a: Rec, b: Rec, prefer?: 'theirs'): { merged: Rec; conflicts: string[] } {
  const merged: Rec = {};
  const conflicts: string[] = [];
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b), ...Object.keys(o)])];
  for (const k of keys) {
    const [ov, av, bv] = [o[k], a[k], b[k]];
    let v: unknown;
    if (same(av, bv)) v = av;
    else if (same(av, ov)) v = bv;
    else if (same(bv, ov)) v = av;
    else if (prefer === 'theirs') v = bv === undefined ? av : bv;
    else { conflicts.push(k); v = av; }
    if (v !== undefined) merged[k] = v;
  }
  return { merged, conflicts };
}

const sortKeys = (r: Rec): Rec => Object.fromEntries(Object.entries(r).sort(([x], [y]) => x.localeCompare(y)));

function parseJSON(raw: string): Rec {
  if (!raw.trim()) return {};
  const v = JSON.parse(raw);
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('顶层不是对象');
  return v as Rec;
}

function byName(list: unknown): Rec {
  const r: Rec = {};
  if (Array.isArray(list)) for (const e of list) if (e && typeof e === 'object' && (e as Rec).name) r[String((e as Rec).name)] = e;
  return r;
}

/** 合并 JSON 登记：origins 按 key、skills 数组按 name，其余顶层字段按 key。 */
export function mergeRegistry(oRaw: string, aRaw: string, bRaw: string, prefer?: 'theirs'): { text: string; conflicts: string[] } {
  const [o, a, b] = [parseJSON(oRaw), parseJSON(aRaw), parseJSON(bRaw)];
  const strip = (r: Rec) => { const { origins: _o, skills: _s, ...rest } = r; return rest; };
  const top = merge3(strip(o), strip(a), strip(b), prefer);
  const conflicts = [...top.conflicts];
  const out: Rec = { ...top.merged };
  if ('origins' in a || 'origins' in b) {
    const m = merge3((o.origins as Rec) ?? {}, (a.origins as Rec) ?? {}, (b.origins as Rec) ?? {}, prefer);
    out.origins = sortKeys(m.merged);
    conflicts.push(...m.conflicts.map((k) => `origins.${k}`));
  }
  if ('skills' in a || 'skills' in b) {
    const m = merge3(byName(o.skills), byName(a.skills), byName(b.skills), prefer);
    // 保持本机顺序，远端新增的接在后面，避免整表重排。
    const order = [...Object.keys(byName(a.skills)), ...Object.keys(m.merged)];
    out.skills = [...new Set(order)].filter((k) => k in m.merged).map((k) => m.merged[k]);
    conflicts.push(...m.conflicts.map((k) => `skills.${k}`));
  }
  return { text: `${JSON.stringify(out, null, 2)}\n`, conflicts };
}

/** 行集合三方合并：两边新增都保留，任一边删除的行去掉。不会冲突。 */
export function mergeLines(oRaw: string, aRaw: string, bRaw: string): string {
  const lines = (s: string) => s.split('\n').filter((l) => l.length);
  const [o, a, b] = [new Set(lines(oRaw)), lines(aRaw), lines(bRaw)];
  const bs = new Set(b);
  const as = new Set(a);
  const kept = a.filter((l) => bs.has(l) || !o.has(l));
  const added = b.filter((l) => !as.has(l) && !o.has(l));
  return [...kept, ...added].join('\n') + '\n';
}

/** git 调用：sync merge-driver %O %A %B %P。结果写回 %A，冲突退出 1。 */
export function runMergeDriver(args: string[]): number {
  const [oPath, aPath, bPath, name = aPath] = args;
  if (!oPath || !aPath || !bPath) throw new Error('用法：skillhub sync merge-driver %O %A %B [%P]');
  const read = (p: string) => (existsSync(p) ? readFileSync(p, 'utf8') : '');
  const prefer = process.env.SKILLHUB_MERGE_PREFER === 'theirs' ? 'theirs' : undefined;
  if (name.endsWith('.json')) {
    let r: { text: string; conflicts: string[] };
    try {
      r = mergeRegistry(read(oPath), read(aPath), read(bPath), prefer);
    } catch (e) {
      process.stderr.write(`skillhub: ${name} 不是合法 JSON，无法按条目合并：${(e as Error).message}\n`);
      return 1;
    }
    if (r.conflicts.length) {
      process.stderr.write(`skillhub: ${name} 同一条目两边改得不一样：${r.conflicts.join(', ')}\n`);
      return 1;
    }
    writeFileSync(aPath, r.text);
    return 0;
  }
  writeFileSync(aPath, mergeLines(read(oPath), read(aPath), read(bPath)));
  return 0;
}

export function renderSync(r: SyncReport & { backup?: string }): string {
  const lines = [`同步：${r.status}${r.message ? ` — ${r.message}` : ''}`];
  if (r.status !== 'not-configured') lines.push(`  本机提交 ${r.committed ? '是' : '否'} · 拉取 ${r.pulled ? '是' : '否'} · 推送 ${r.pushed ? '是' : '否'}`);
  if (r.backup) lines.push(`  接入前的本机文件已备份到 ${r.backup}`);
  return lines.join('\n') + '\n';
}
