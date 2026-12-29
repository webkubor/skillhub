/**
 * 确定性技能清理与收口（`skillhub prune`）。
 *
 * 默认 dry-run（只预览不写磁盘），显式 `--apply` 才落地：
 * 1. missingRoots: 注释 roots.txt / roots-third-party.txt 中已不存在的目录行（先备份原文件）
 * 2. brokenSymlinks: 清理各运行时目录中的悬空断链
 * 3. duplicateSymlinks: 清理同一 Agent 共享加载域内指向相同 realpath 的冗余软链（尊重白名单，绝不删实体目录）
 * 4. archivedSymlinks: 清理 lifecycle=archived 技能在运行时目录的残留软链（不动源仓、不动实体目录）
 * 5. unused: 仅审计近 N 天零读取/零使用的技能；仅在显式 `--archive-unused --apply` 时标记为 archived
 */
import {
  copyFileSync,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  configDir,
  expandHome,
  loadRoots,
  ROOTS_FILE,
  runtimeDirs,
  scanRoots,
  THIRD_PARTY_FILE,
} from './config.js';
import { DEFAULT_ALLOWED_DUPLICATES, DEFAULT_EXCLUDES } from './roots.js';
import { scanSkills } from './scan.js';
import { applySkillRegistries } from './origin.js';
import { UsageStore } from './usage.js';

export interface PruneRootItem {
  file: string;
  line: number;
  raw: string;
  resolved: string;
  applied: boolean;
}

export interface PruneSymlinkItem {
  runtime: string;
  name: string;
  path: string;
  target: string;
  keptPath?: string;
  reason: 'broken-symlink' | 'duplicate-symlink' | 'archived-symlink';
  applied: boolean;
}

export interface PruneSkippedItem {
  path: string;
  reason: string;
}

export interface PruneUnusedItem {
  name: string;
  category: string;
  origin: string;
  archived: boolean;
}

export interface PruneReport {
  mode: 'dry-run' | 'apply';
  missingRoots: PruneRootItem[];
  brokenSymlinks: PruneSymlinkItem[];
  duplicateSymlinks: PruneSymlinkItem[];
  archivedSymlinks: PruneSymlinkItem[];
  skipped: PruneSkippedItem[];
  unusedDays: number;
  unusedCount: number;
  unused: PruneUnusedItem[];
  backups: string[];
  summary: {
    candidates: number;
    applied: number;
    skipped: number;
    unusedCount: number;
  };
}

export interface PruneOptions {
  apply?: boolean;
  target?: string;
  unusedDays?: number;
  archiveUnused?: boolean;
  roots?: string[];
  now?: Date;
}

interface MountEntry {
  runtime: string;
  name: string;
  path: string;
  isSymlink: boolean;
  realpath: string;
}

function home(): string {
  return process.env.HOME ?? homedir();
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function formatDateStamp(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function formatBackupStamp(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

/** 同一 Agent 会同时扫描的目录组，按保留优先级从高到低排列。 */
function sharedMountGroups(): Array<Array<{ label: string; dir: string }>> {
  const h = home();
  return [
    [
      { label: 'agents', dir: join(h, '.agents', 'skills') },
      { label: 'gemini', dir: join(h, '.gemini', 'config', 'skills') },
      { label: 'antigravity-cli', dir: join(h, '.gemini', 'antigravity-cli', 'skills') },
    ],
  ];
}

function allowedDuplicatePaths(): Set<string> {
  const out = new Set<string>();
  for (const rule of DEFAULT_ALLOWED_DUPLICATES) {
    for (const p of rule.paths) {
      const resolved = resolve(expandHome(p));
      out.add(resolved);
      // 兼容 SKILL.md 路径和目录路径两种比对
      if (resolved.endsWith('/SKILL.md')) out.add(resolved.slice(0, -'/SKILL.md'.length));
    }
  }
  return out;
}

function pruneMissingRootFiles(
  apply: boolean,
  now: Date,
  backups: string[],
): PruneRootItem[] {
  const dir = configDir();
  const items: PruneRootItem[] = [];
  const dateStamp = formatDateStamp(now);
  const bakStamp = formatBackupStamp(now);

  for (const filename of [ROOTS_FILE, THIRD_PARTY_FILE]) {
    const file = join(dir, filename);
    if (!existsSync(file)) continue;
    const content = readFileSync(file, 'utf8');
    const lines = content.split(/\r?\n/);
    const nextLines = [...lines];
    let dirty = false;

    for (let i = 0; i < lines.length; i += 1) {
      const trimmed = lines[i].trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const resolved = resolve(expandHome(trimmed));
      if (!isDir(resolved)) {
        items.push({
          file,
          line: i + 1,
          raw: trimmed,
          resolved,
          applied: apply,
        });
        if (apply) {
          nextLines[i] = `# [pruned ${dateStamp} missing] ${trimmed}`;
          dirty = true;
        }
      }
    }

    if (apply && dirty) {
      const bak = `${file}.bak-${bakStamp}`;
      copyFileSync(file, bak);
      backups.push(bak);
      writeFileSync(file, nextLines.join('\n'), 'utf8');
    }
  }
  return items;
}

function collectRuntimeTargets(target?: string): Array<{ label: string; dir: string }> {
  const info = loadRoots();
  const base = runtimeDirs(info.runtimes, target).map((r) => ({ label: r.label, dir: r.dir }));
  const h = home();
  const extra = [
    { label: 'antigravity-cli', dir: join(h, '.gemini', 'antigravity-cli', 'skills') },
  ];
  const seen = new Set(base.map((b) => b.dir));
  for (const e of extra) {
    if (target && target !== e.label) continue;
    if (!seen.has(e.dir)) {
      base.push(e);
      seen.add(e.dir);
    }
  }
  return base;
}

function pruneBrokenSymlinks(
  targets: Array<{ label: string; dir: string }>,
  apply: boolean,
): PruneSymlinkItem[] {
  const items: PruneSymlinkItem[] = [];
  for (const rt of targets) {
    if (!existsSync(rt.dir)) continue;
    let entries: string[];
    try {
      entries = readdirSync(rt.dir);
    } catch {
      continue;
    }
    for (const name of entries.sort()) {
      const full = join(rt.dir, name);
      try {
        const st = lstatSync(full);
        if (!st.isSymbolicLink()) continue;
        if (!existsSync(full)) {
          const target = readlinkSync(full);
          if (apply) unlinkSync(full);
          items.push({
            runtime: rt.label,
            name,
            path: full,
            target,
            reason: 'broken-symlink',
            applied: apply,
          });
        }
      } catch {
        // 无法 stat 的条目跳过
      }
    }
  }
  return items;
}

function pruneDuplicateSymlinks(
  apply: boolean,
  targetFilter: string | undefined,
  skipped: PruneSkippedItem[],
): PruneSymlinkItem[] {
  const allowed = allowedDuplicatePaths();
  const items: PruneSymlinkItem[] = [];

  for (const group of sharedMountGroups()) {
    const byName = new Map<string, MountEntry[]>();
    for (const rt of group) {
      if (!existsSync(rt.dir)) continue;
      let entries: string[];
      try {
        entries = readdirSync(rt.dir);
      } catch {
        continue;
      }
      for (const name of entries.sort()) {
        const full = join(rt.dir, name);
        try {
          const st = lstatSync(full);
          const isSymlink = st.isSymbolicLink();
          if (!existsSync(full)) continue; // 断链由 brokenSymlinks 处理
          if (!existsSync(join(full, 'SKILL.md'))) continue;
          const rp = realpathSync(full);
          const list = byName.get(name) ?? [];
          list.push({ runtime: rt.label, name, path: full, isSymlink, realpath: rp });
          byName.set(name, list);
        } catch {
          // ignore
        }
      }
    }

    for (const [, mounts] of byName) {
      if (mounts.length < 2) continue;
      // 按相同 realpath 分组，只处理确凿指向同一真源的重复挂载
      const byReal = new Map<string, MountEntry[]>();
      for (const m of mounts) {
        const list = byReal.get(m.realpath) ?? [];
        list.push(m);
        byReal.set(m.realpath, list);
      }
      for (const [, sameTarget] of byReal) {
        if (sameTarget.length < 2) continue;
        // 优先保留非软链实体目录；全都是软链时保留组内优先级最高（排在最前）的那个
        const keeper = sameTarget.find((m) => !m.isSymlink) ?? sameTarget[0];
        for (const m of sameTarget) {
          if (m.path === keeper.path) continue;
          if (targetFilter && m.runtime !== targetFilter) continue;
          if (allowed.has(resolve(m.path))) {
            skipped.push({ path: m.path, reason: 'allowed-duplicate' });
            continue;
          }
          if (!m.isSymlink) {
            skipped.push({ path: m.path, reason: 'non-symlink-directory' });
            continue;
          }
          const rawTarget = readlinkSync(m.path);
          if (apply) unlinkSync(m.path);
          items.push({
            runtime: m.runtime,
            name: m.name,
            path: m.path,
            target: rawTarget,
            keptPath: keeper.path,
            reason: 'duplicate-symlink',
            applied: apply,
          });
        }
      }
    }
  }
  return items;
}

function pruneArchivedSymlinks(
  targets: Array<{ label: string; dir: string }>,
  archivedNames: Set<string>,
  apply: boolean,
  skipped: PruneSkippedItem[],
): PruneSymlinkItem[] {
  if (!archivedNames.size) return [];
  const items: PruneSymlinkItem[] = [];
  for (const rt of targets) {
    if (!existsSync(rt.dir)) continue;
    for (const name of [...archivedNames].sort()) {
      const full = join(rt.dir, name);
      try {
        const st = lstatSync(full);
        if (!st.isSymbolicLink()) {
          skipped.push({ path: full, reason: 'archived-non-symlink-kept' });
          continue;
        }
        const rawTarget = readlinkSync(full);
        if (apply) unlinkSync(full);
        items.push({
          runtime: rt.label,
          name,
          path: full,
          target: rawTarget,
          reason: 'archived-symlink',
          applied: apply,
        });
      } catch {
        // 不存在则忽略
      }
    }
  }
  return items;
}

export async function runPrune(opts: PruneOptions = {}): Promise<PruneReport> {
  const apply = opts.apply === true;
  const unusedDays = Math.max(1, opts.unusedDays ?? 30);
  const now = opts.now ?? new Date();
  const backups: string[] = [];
  const skipped: PruneSkippedItem[] = [];

  const info = loadRoots();
  if (opts.target) {
    const valid = new Set([...info.runtimes.map((r) => r.name), 'antigravity-cli']);
    if (!valid.has(opts.target)) {
      throw new Error(`--target 必须是 ${[...valid].join(', ')} 之一`);
    }
  }

  const missingRoots = opts.target ? [] : pruneMissingRootFiles(apply, now, backups);
  const targets = collectRuntimeTargets(opts.target);
  const brokenSymlinks = pruneBrokenSymlinks(targets, apply);
  const duplicateSymlinks = pruneDuplicateSymlinks(apply, opts.target, skipped);

  // 读取生命周期与使用遥测
  const store = new UsageStore();
  let archivedSymlinks: PruneSymlinkItem[] = [];
  const unused: PruneUnusedItem[] = [];
  try {
    const lifecycles = store.lifecycle();
    const archivedSet = new Set(lifecycles.filter((r) => r.status === 'archived').map((r) => r.skill));
    archivedSymlinks = pruneArchivedSymlinks(targets, archivedSet, apply, skipped);

    // 计算近 unusedDays 天内有读取或执行的技能集合
    const cutoffMs = now.getTime() - unusedDays * 24 * 60 * 60 * 1000;
    const activeNames = new Set<string>();
    for (const r of store.frequency(unusedDays)) {
      if (r.uses > 0) activeNames.add(r.skill);
    }
    for (const r of store.reads()) {
      const ts = Date.parse(String((r as Record<string, unknown>).created_at ?? ''));
      if (!Number.isNaN(ts) && ts >= cutoffMs) {
        const skill = String((r as Record<string, unknown>).skill ?? '');
        if (skill) activeNames.add(skill);
      }
    }

    const scanRootsList = opts.roots?.length ? opts.roots : scanRoots(info);
    const scanResult = applySkillRegistries(
      await scanSkills({
        roots: scanRootsList,
        excludePrefixes: DEFAULT_EXCLUDES,
        allowedDuplicates: DEFAULT_ALLOWED_DUPLICATES,
      }),
    );

    for (const s of scanResult.skills) {
      if (archivedSet.has(s.name)) continue;
      if (activeNames.has(s.name)) continue;
      const shouldArchive = apply && opts.archiveUnused === true;
      if (shouldArchive) {
        store.setLifecycle(s.name, 'archived', `pruned: unused for ${unusedDays}d`);
      }
      unused.push({
        name: s.name,
        category: s.category,
        origin: s.origin,
        archived: shouldArchive,
      });
    }
  } finally {
    store.close();
  }

  const candidates =
    missingRoots.length +
    brokenSymlinks.length +
    duplicateSymlinks.length +
    archivedSymlinks.length;
  const applied = apply ? candidates : 0;

  return {
    mode: apply ? 'apply' : 'dry-run',
    missingRoots,
    brokenSymlinks,
    duplicateSymlinks,
    archivedSymlinks,
    skipped,
    unusedDays,
    unusedCount: unused.length,
    unused,
    backups,
    summary: {
      candidates,
      applied,
      skipped: skipped.length,
      unusedCount: unused.length,
    },
  };
}

export function renderPrune(report: PruneReport): string {
  const lines: string[] = [];
  const tag = report.mode === 'apply' ? '已执行' : '预览（加 --apply 落地）';
  lines.push(
    `skillhub prune [${tag}]：失效根 ${report.missingRoots.length} · 断链 ${report.brokenSymlinks.length} · 重复软链 ${report.duplicateSymlinks.length} · 已归档残留 ${report.archivedSymlinks.length} · 近 ${report.unusedDays} 天未使用 ${report.unusedCount}`,
  );
  if (report.missingRoots.length) {
    lines.push('\n[失效根清单]');
    for (const r of report.missingRoots) {
      lines.push(`  ${r.applied ? '✓' : '·'} ${r.file}:${r.line}  ${r.raw}`);
    }
  }
  if (report.brokenSymlinks.length) {
    lines.push('\n[断链软链]');
    for (const s of report.brokenSymlinks) {
      lines.push(`  ${s.applied ? '✓' : '·'} ${s.path} -> ${s.target}`);
    }
  }
  if (report.duplicateSymlinks.length) {
    lines.push('\n[同源重复软链]');
    for (const s of report.duplicateSymlinks) {
      lines.push(`  ${s.applied ? '✓' : '·'} ${s.path} (保留 ${s.keptPath})`);
    }
  }
  if (report.archivedSymlinks.length) {
    lines.push('\n[已归档残留软链]');
    for (const s of report.archivedSymlinks) {
      lines.push(`  ${s.applied ? '✓' : '·'} ${s.path}`);
    }
  }
  if (report.backups.length) {
    lines.push('\n[备份]');
    for (const b of report.backups) lines.push(`  ${b}`);
  }
  if (report.skipped.length) {
    lines.push(`\n跳过 ${report.skipped.length} 项受保护/非软链条目（--json 查看明细）`);
  }
  if (report.summary.candidates === 0) {
    lines.push('无需清理项，状态干净。');
  }
  return `${lines.join('\n')}\n`;
}
