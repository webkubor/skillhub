/**
 * 把自己维护的 skill 装到本机各 Agent 运行时目录（默认软链）。
 * 2026-12-04 自 CortexOS scripts/skill/install.mjs 迁入（webkubor/skillhub#7）。
 *
 * - 技能来源：唯一根清单的「自己维护」部分（config.ts）。第三方根不进安装分发：
 *   原脚本注释写明 2026-11-17 清退 282 个第三方 skill 的教训，但代码仍把第三方注册表拼了进去，迁入时按注释意图修正。
 * - 集合名：参数等于某个根所在仓库的目录名（如 writing-standard-skills）时，展开为该根下全部 skill，
 *   不再依赖 CortexOS 的 skill-origins.json。
 * - 覆盖与卸载一律「挪而不删」，备份在 ~/.local/state/skill-install/install-backups。
 */
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { loadRoots, runtimeDirs } from './config.js';

const MARKER = '.skill-install.json';
const IGNORED = new Set(['.git', 'node_modules', '__pycache__', '.venv', 'dist', 'output']);

export interface InstallableSkill { name: string; dir: string; root: string }

function skillName(dir: string): string {
  const file = join(dir, 'SKILL.md');
  if (!existsSync(file)) return '';
  const m = readFileSync(file, 'utf8').match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const n = m?.[1].match(/^name:\s*['"]?([a-zA-Z0-9_-]+)['"]?\s*$/m);
  return n ? n[1] : '';
}

function subDirs(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.') && !IGNORED.has(e.name)).map((e) => e.name);
  } catch { return []; }
}

export function discoverInstallable(roots: string[] = loadRoots().source): InstallableSkill[] {
  const found = new Map<string, InstallableSkill>();
  const visit = (dir: string, root: string, depth: number) => {
    const own = skillName(dir);
    if (own) { if (!found.has(own)) found.set(own, { name: own, dir, root }); return; }
    if (depth <= 0) return;
    for (const child of subDirs(dir)) visit(join(dir, child), root, depth - 1);
  };
  // 一仓一 skill（根即 skill）或一仓多 skill（根下子目录）；分类目录再下一层（如 CortexOS/skills/<cat>/<name>）。
  for (const root of roots) visit(root, root, 2);
  return [...found.values()];
}

/** 根所在仓库目录名（…/writing-standard-skills/skills → writing-standard-skills）。 */
export function collectionName(root: string): string {
  const b = basename(root);
  return b === 'skills' || b === 'companies' ? basename(dirname(root)) : b;
}

function exists(p: string): boolean { try { lstatSync(p); return true; } catch { return false; } }
function isOwnLink(dest: string, src: string): boolean {
  try { return lstatSync(dest).isSymbolicLink() && realpathSync(dest) === realpathSync(src); } catch { return false; }
}
function isOwnCopy(dest: string, src: string): boolean {
  try {
    const marker = join(dest, MARKER);
    if (lstatSync(marker).isSymbolicLink()) return false;
    return JSON.parse(readFileSync(marker, 'utf8')).source === src;
  } catch { return false; }
}
function backup(dest: string, log: (s: string) => void): string {
  const dir = join(process.env.HOME ?? homedir(), '.local', 'state', 'skill-install', 'install-backups');
  mkdirSync(dir, { recursive: true });
  const target = join(dir, basename(dest) + '-' + randomUUID());
  renameSync(dest, target);
  log(`  backup: ${dest} -> ${target}`);
  return target;
}

export interface InstallOptions { names: string[]; target?: string; copy?: boolean; list?: boolean; uninstall?: boolean; check?: boolean; log?: (s: string) => void; err?: (s: string) => void }

/** 返回失败数（0 = 全部成功）。 */
export function runInstall(opts: InstallOptions): number {
  const log = opts.log ?? ((s: string) => console.log(s));
  const err = opts.err ?? ((s: string) => console.error(s));
  const info = loadRoots();
  const runtimeNames = info.runtimes.map((r) => r.name);
  if (opts.target && !runtimeNames.includes(opts.target)) {
    err(`error: --target 必须是 ${runtimeNames.join(', ')} 之一`);
    return 1;
  }
  if (!info.configured && !opts.names.length && !opts.list && !opts.check) {
    err(`error: 还没有根清单（${join(info.configDir, 'roots.txt')}），拒绝按内置兜底根批量安装；先 skillhub roots import <CortexOS 目录>，或指明 skill 名`);
    return 1;
  }
  const all = discoverInstallable(info.source);
  let skills = all;
  if (opts.names.length) {
    const wanted = new Set(opts.names);
    for (const n of [...wanted]) {
      const members = all.filter((s) => collectionName(s.root) === n);
      if (members.length && !all.some((s) => s.name === n)) {
        wanted.delete(n);
        for (const m of members) wanted.add(m.name);
      }
    }
    const missing = [...wanted].filter((n) => !all.some((s) => s.name === n));
    if (missing.length) { err(`error: 根清单里没有这些 skill: ${missing.join(', ')}`); return 1; }
    skills = all.filter((s) => wanted.has(s.name));
  }
  const targets = runtimeDirs(info.runtimes, opts.target);
  let failures = 0;
  for (const skill of skills) {
    log(`${skill.name}  (${skill.dir})`);
    for (const t of targets) {
      const dest = join(t.dir, skill.name);
      try {
        if (opts.list) {
          const state = exists(dest) ? 'installed' : existsSync(t.dir) || t.create ? 'available' : 'directory absent';
          log(`  ${t.label}: ${state} -> ${dest}`);
        } else if (opts.uninstall) {
          if (isOwnLink(dest, skill.dir)) { unlinkSync(dest); log(`  removed symlink: ${dest}`); } // Linux 上 rmSync 对指向目录的软链报 EISDIR，软链一律 unlink
          else if (exists(dest) && !lstatSync(dest).isSymbolicLink() && isOwnCopy(dest, skill.dir)) { backup(dest, log); log(`  uninstalled copy (preserved in backups): ${dest}`); }
          else if (exists(dest)) { err(`error: ${t.label}: 无关的同名安装已保留: ${dest}`); failures++; }
          else log(`  not installed: ${dest}`);
        } else if (opts.check) {
          const ok = isOwnLink(dest, skill.dir) || (exists(dest) && !lstatSync(dest).isSymbolicLink() && isOwnCopy(dest, skill.dir));
          if (!ok && (existsSync(t.dir) || t.create)) { log(`  drift: ${t.label} -> ${dest}`); failures++; }
        } else {
          if (!opts.copy && isOwnLink(dest, skill.dir)) { log(`  unchanged: ${dest}`); continue; }
          // --copy 每次重新复制（旧副本挪进备份）：只比 marker 的来源路径会让源码更新后副本永远停在旧版。
          if (exists(dest) && !isOwnLink(dest, skill.dir) && !isOwnCopy(dest, skill.dir)) {
            // 断链且原先指向某个登记根（自家旧源搬走了）：视为自家残留，备份后重装；指向别处的断链不碰。
            let ours = false;
            try {
              if (lstatSync(dest).isSymbolicLink() && !existsSync(dest)) {
                const target = resolve(dirname(dest), readlinkSync(dest));
                ours = target === skill.dir || info.source.some((r) => target === r || target.startsWith(r + '/'));
              }
            } catch { /* ignore */ }
            if (!ours) throw new Error(`同名安装属于其他来源，已保留: ${dest}`);
          }
          if (!existsSync(t.dir)) {
            if (!t.create) { log(`  skipped ${t.label}: directory absent (${t.dir})`); continue; }
            mkdirSync(t.dir, { recursive: true });
          }
          const previous = exists(dest) ? backup(dest, log) : null;
          try {
            if (opts.copy) {
              cpSync(skill.dir, dest, { recursive: true, verbatimSymlinks: true });
              writeFileSync(join(dest, MARKER), JSON.stringify({ source: skill.dir }) + '\n');
              log(`  installed copy: ${dest}`);
            } else {
              symlinkSync(skill.dir, dest);
              log(`  installed symlink: ${dest}`);
            }
          } catch (e) {
            if (previous) { if (exists(dest)) rmSync(dest, { recursive: true, force: true }); renameSync(previous, dest); }
            throw e;
          }
        }
      } catch (e) {
        failures++;
        err(`error: ${t.label}: ${(e as Error).message}`);
      }
    }
  }
  return failures;
}
