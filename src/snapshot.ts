/**
 * Skill 不可变基线快照：整改或优化前冻结一份，之后用 diff 比对是否退化。
 *
 * 2026-12-04 从 CortexOS internal/skill/snapshot.go 迁入（owner 拍板：skill 管理整体归集到 skillhub，
 * 关联 webkubor/skillhub#7）。行为与原 Go 实现一致：排除 .git/node_modules 等目录与 .DS_Store，
 * 全文件 SHA256 指纹按路径字典序汇总，目标目录已存在时拒绝覆盖。
 *
 * 存储位置：
 *   新快照写入 `<SKILLHUB_DATA_DIR>/skill-snapshots/<skill>/<version>-<YYYYMMDD-HHMMSS>-<hash8>`，
 *   SKILLHUB_DATA_DIR 默认 ~/.local/state/skillhub（见 usage.ts dataDirectory）。
 *   CortexOS 时代的快照在 `<CORTEXOS_ROOT>/var/skill-snapshots`（CORTEXOS_ROOT 默认 ~/dev/cs/CortexOS）。
 *   旧目录只读兼容：存在就一并列出、可作为 diff 基线，不迁移、不删除、不往里写。
 */
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { FRONTMATTER_BLOCK } from './contract.js';
import { dataDirectory } from './usage.js';

export interface FileEntry {
  path: string;
  size: number;
  hash: string;
}

export interface SnapshotMetadata {
  id: string;
  skill_name: string;
  version: string;
  source_path: string;
  snapshot_dir: string;
  created_at: string;
  hash: string;
  files: FileEntry[] | null;
}

export interface SnapshotOptions {
  /** 快照根目录；为空时用 snapshotStoreRoot()。 */
  storageRoot?: string;
  /** 显式快照目录（--out）；为空时自动生成。 */
  snapshotDir?: string;
}

const EXCLUDED_DIRS = new Set(['.git', '.venv', 'node_modules', '__pycache__', 'dist', 'tmp', '.tmp']);
const EXCLUDED_FILES = new Set(['.ds_store', 'snapshot.json']);

/** 判断文件或目录是否排除在快照（以及打包）之外，按 basename 小写比较。 */
export function isExcluded(relPath: string, isDir: boolean): boolean {
  const base = basename(relPath).toLowerCase();
  return isDir ? EXCLUDED_DIRS.has(base) : EXCLUDED_FILES.has(base);
}

/** 新快照的存储根：<SKILLHUB_DATA_DIR>/skill-snapshots。 */
export function snapshotStoreRoot(): string {
  return join(dataDirectory(), 'skill-snapshots');
}

/** CortexOS 源码根（只读兼容旧数据用）：CORTEXOS_ROOT，缺省 ~/dev/cs/CortexOS。 */
export function legacyCortexRoot(): string {
  const env = process.env.CORTEXOS_ROOT;
  if (env !== undefined) return env;
  return resolve(process.env.HOME ?? '.', 'dev/cs/CortexOS');
}

/** 旧 CortexOS 快照目录（@var/skill-snapshots），只读。 */
export function legacySnapshotRoots(): string[] {
  const root = legacyCortexRoot();
  if (!root) return [];
  return [join(root, 'var', 'skill-snapshots')];
}

const SEMVER_TOP = /^version:\s*["']?([^"'\s#]+)["']?(\s*#.*)?$/m;
const SEMVER_NESTED = /^([ \t]+version:\s*)["']?([^"'\s#]+)["']?(\s*#.*)?$/m;

/** 从 SKILL.md 提取版本号：先顶层 version:，再任意缩进的 version:（与 Go ExtractVersion 一致）。 */
export function extractVersion(content: string): string {
  const fm = content.match(FRONTMATTER_BLOCK);
  if (!fm) return '';
  const top = fm[1].match(SEMVER_TOP);
  if (top) return top[1].trim();
  const nested = fm[1].match(SEMVER_NESTED);
  if (nested) return nested[2].trim();
  return '';
}

/** 取第一行 `name:` 的值（与 Go 一致：逐行扫，不限 frontmatter）。 */
export function extractNameLine(content: string): string {
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.startsWith('name:')) {
      return trimmed.slice('name:'.length).trim().replace(/^["']+|["']+$/g, '');
    }
  }
  return '';
}

function sha256(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function walkFiles(root: string, dir: string, out: FileEntry[]): void {
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    const full = join(dir, entry.name);
    const rel = relative(root, full);
    if (entry.isDirectory()) {
      if (isExcluded(rel, true)) continue;
      walkFiles(root, full, out);
      continue;
    }
    if (isExcluded(rel, false)) continue;
    // 与 Go WalkDir 一致：符号链接不展开目录，按文件读取内容，size 取 lstat。
    const data = readFileSync(full);
    out.push({ path: rel.split(sep).join('/'), size: lstatSync(full).size, hash: sha256(data) });
  }
}

/** 计算目录中全部有效文件的总体哈希与文件清单（按路径字典序，结果确定）。 */
export function computeDirectoryHash(dir: string): { hash: string; files: FileEntry[] } {
  const files: FileEntry[] = [];
  walkFiles(dir, dir, files);
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const hasher = createHash('sha256');
  for (const f of files) hasher.update(`${f.path}:${f.hash}:${f.size}\n`);
  return { hash: hasher.digest('hex'), files };
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

function stampLocal(d: Date): string {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

/** Go time.RFC3339（本地时区，带偏移，UTC 时写 Z）。 */
function rfc3339Local(d: Date): string {
  const off = -d.getTimezoneOffset();
  const zone = off === 0 ? 'Z' : `${off > 0 ? '+' : '-'}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${zone}`;
}

/** 为指定 Skill 目录创建只读快照。目标目录已存在时拒绝覆盖。 */
export function createSnapshot(sourceDir: string, opts: SnapshotOptions = {}): SnapshotMetadata {
  let content: string;
  try {
    content = readFileSync(join(sourceDir, 'SKILL.md'), 'utf8');
  } catch (err) {
    throw new Error(`找不到 SKILL.md: ${(err as Error).message}`);
  }
  const version = extractVersion(content) || 'unversioned';
  const skillName = extractNameLine(content) || basename(sourceDir);

  let overall: { hash: string; files: FileEntry[] };
  try {
    overall = computeDirectoryHash(sourceDir);
  } catch (err) {
    throw new Error(`计算目录指纹失败: ${(err as Error).message}`);
  }

  const now = new Date();
  const shortHash = overall.hash.slice(0, 8);
  let snapshotDir = opts.snapshotDir ?? '';
  if (!snapshotDir) {
    const storageRoot = opts.storageRoot ?? snapshotStoreRoot();
    if (!storageRoot) throw new Error('未指定存储根目录 StorageRoot');
    snapshotDir = join(storageRoot, skillName, `${version}-${stampLocal(now)}-${shortHash}`);
  }

  if (existsSync(snapshotDir)) {
    throw new Error(`快照目录已存在，拒绝静默覆盖以保护基线: ${snapshotDir}`);
  }
  mkdirSync(snapshotDir, { recursive: true });

  for (const entry of overall.files) {
    const src = join(sourceDir, ...entry.path.split('/'));
    const dst = join(snapshotDir, ...entry.path.split('/'));
    mkdirSync(dirname(dst), { recursive: true });
    try {
      copyFileSync(src, dst);
    } catch (err) {
      throw new Error(`复制文件失败 (${entry.path}): ${(err as Error).message}`);
    }
  }

  const meta: SnapshotMetadata = {
    id: `${skillName}@${shortHash}`,
    skill_name: skillName,
    version,
    source_path: sourceDir,
    snapshot_dir: snapshotDir,
    created_at: rfc3339Local(now),
    hash: overall.hash,
    files: overall.files.length ? overall.files : null,
  };
  try {
    writeFileSync(join(snapshotDir, 'snapshot.json'), JSON.stringify(meta, null, 2), { mode: 0o644 });
  } catch (err) {
    throw new Error(`写入 snapshot.json 失败: ${(err as Error).message}`);
  }
  return meta;
}

function listIn(storageRoot: string, skillName: string): SnapshotMetadata[] {
  const dir = join(storageRoot, skillName);
  let entries;
  try {
    if (!statSync(dir).isDirectory()) return [];
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const list: SnapshotMetadata[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      const meta = JSON.parse(readFileSync(join(dir, entry.name, 'snapshot.json'), 'utf8')) as SnapshotMetadata;
      // 以实际所在目录为准：旧 CortexOS 快照记录的绝对路径会随仓库搬家失效（实测 ~/dev/CortexOS → ~/dev/cs/CortexOS）。
      meta.snapshot_dir = join(dir, entry.name);
      list.push(meta);
    } catch { /* 缺 snapshot.json 或损坏的目录不算快照 */ }
  }
  return list;
}

function createdMs(s: SnapshotMetadata): number {
  const t = Date.parse(s.created_at);
  return Number.isNaN(t) ? 0 : t;
}

/**
 * 列出某 Skill 的全部快照（新存储 + 旧 CortexOS 目录只读兼容），按创建时间倒序。
 * 传 storageRoots 时只查这些根（测试与显式调用用）。
 */
export function listSnapshots(skillName: string, storageRoots?: string[]): SnapshotMetadata[] {
  const roots = storageRoots ?? [snapshotStoreRoot(), ...legacySnapshotRoots()];
  const seen = new Set<string>();
  const list: SnapshotMetadata[] = [];
  for (const root of roots) {
    for (const s of listIn(root, skillName)) {
      const key = resolve(s.snapshot_dir || '');
      if (seen.has(key)) continue;
      seen.add(key);
      list.push(s);
    }
  }
  return list.sort((a, b) => createdMs(b) - createdMs(a));
}
