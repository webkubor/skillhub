/**
 * Skill 来源标记（origin）侧车登记。移植自 CortexOS cmd/skill_origin.go。
 *
 * 为什么是侧车而不是写进 SKILL.md：第三方 skill 文件只读（收编等于替别人管版本，
 * 还会被上游升级冲掉），所以来源由 skillhub 自己记账。
 *
 * 语义三态（contract.ts 的 originKind 是分类真源）：
 *   private            自有仓、已纳管（默认）
 *   managed:<repo>     自己维护但源码在私有仓/本地（如 managed:local）
 *   opensource:<o/n>   第三方开源，版本跟上游走，不欠 version 账
 *
 * 登记文件位置：~/.config/skillhub/skill-origins.json（SKILLHUB_ORIGINS_FILE 覆盖）。
 * 它是个人机器的登记（含本地路径与私有仓名），skillhub 是公开仓，不能放进仓库。
 *
 * 键形态 "<skill 名>@<root 标识>"：同名 skill 可能来自多个 root；root 标识取路径末段的
 * 稳定成分（~/.dsh/skills → dsh-skills），换机器、换 worktree 都命中同一条。
 * skillhub 的扫描根比 CortexOS 宽（如 ~/dev/agent-infra），所以「skill 的 root」取
 * SKILL.md 所在目录的上一级 —— 与 CortexOS 注册根直接放 skill 目录的布局一致。
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, normalize, sep } from 'node:path';
import { originKind, validateOrigin, type OriginKind } from './contract.js';
import { loadScopeFile, resolveSkillScope, scopeIndex } from './scope.js';
import type { ScanResult } from './types.js';

export interface OriginEntry {
  skill: string;
  root: string;
  path: string;
  origin: string;
  note?: string;
  updated: string;
  /** 旧登记里的附加字段（source / local_source / update 等）原样保留。 */
  [key: string]: unknown;
}

export interface OriginRegistry {
  version: number;
  origins: Record<string, OriginEntry>;
}

export function originsFilePath(): string {
  return process.env.SKILLHUB_ORIGINS_FILE
    || join(process.env.HOME ?? '.', '.config', 'skillhub', 'skill-origins.json');
}

export function nowUTCStamp(date = new Date()): string {
  return date.toISOString().replace('T', ' ').slice(0, 19);
}

/** SKILL.md → skill 的 root（skill 目录的上一级）。 */
export function skillRootOf(skillMDPath: string): string {
  return dirname(dirname(skillMDPath));
}

/** 取 git 仓名。worktree 的 .git 是文件（gitdir: <主仓>/.git/worktrees/<名>），要解析到主仓名。 */
export function repoNameFromGit(dir: string, gitPath: string): string {
  let info;
  try {
    info = statSync(gitPath);
  } catch {
    return '';
  }
  if (info.isDirectory()) return basename(dir);
  let line: string;
  try {
    line = readFileSync(gitPath, 'utf8').trim();
  } catch {
    return basename(dir);
  }
  if (!line.startsWith('gitdir:')) return basename(dir);
  const rest = line.slice('gitdir:'.length).trim();
  if (!rest) return basename(dir);
  const parts = normalize(rest).split(sep);
  for (let i = 1; i < parts.length; i += 1) {
    if (parts[i] === '.git') return parts[i - 1];
  }
  return basename(dir);
}

/** worktree 形态路径（<main>/.claude/worktrees/<name>/…）取主仓名；解析不出退回 worktree 名。 */
function repoNameFromWorktreePath(path: string): string {
  const parts = normalize(path).split(sep);
  for (let i = 1; i + 1 < parts.length; i += 1) {
    if (parts[i] !== 'worktrees') continue;
    let worktreeDir = join(...parts.slice(0, i + 2));
    if (!isAbsolute(worktreeDir)) worktreeDir = sep + worktreeDir;
    const name = repoNameFromGit(worktreeDir, join(worktreeDir, '.git'));
    return name || parts[i + 1];
  }
  return '';
}

/** root 路径 → 跨机稳定标识：~/.dsh/skills → dsh-skills；<repo>/skills → <repo>-skills。 */
export function originRootID(root: string): string {
  const trimmed = root.replace(/\/+$/, '');
  if (!trimmed) return 'unknown-root';
  const parts = trimmed.split(sep);
  if (parts.length >= 2) {
    let repo = parts[parts.length - 2].replace(/^\./, '');
    if (parts.length >= 3 && parts[parts.length - 3] === 'worktrees') {
      const main = repoNameFromWorktreePath(trimmed);
      if (main) repo = main;
    }
    if (repo) return `${repo}-${parts[parts.length - 1]}`;
    return `${parts[parts.length - 2].replace(/^\./, '')}-${parts[parts.length - 1]}`;
  }
  return parts[parts.length - 1].replace(/^\./, '');
}

export function originKey(name: string, root: string): string {
  return `${name}@${originRootID(root)}`;
}

/** 读侧车。不存在返回空登记（第一次用就该是空的）。 */
export function loadOrigins(path = originsFilePath()): OriginRegistry {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, origins: {} };
    throw new Error(`读 origin 侧车失败: ${(error as Error).message}`);
  }
  let reg: OriginRegistry;
  try {
    reg = JSON.parse(raw) as OriginRegistry;
  } catch (error) {
    throw new Error(`origin 侧车解析失败（${path}）: ${(error as Error).message}`);
  }
  if (!reg.origins || typeof reg.origins !== 'object') reg.origins = {};
  if (!reg.version) reg.version = 1;
  return reg;
}

/** 写侧车（临时文件 + rename，避免半截文件）。 */
export function saveOrigins(reg: OriginRegistry, path = originsFilePath()): void {
  reg.version = 1;
  // 按 key 排序落盘：多台机器各自追加时 diff 稳定，跨机同步的合并结果也是这个顺序。
  reg.origins = Object.fromEntries(Object.entries(reg.origins).sort(([a], [b]) => a.localeCompare(b)));
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(reg, null, 2)}\n`);
  renameSync(tmp, path);
}

/** skill 路径上可能出现的 root 标识：单段与相邻两段拼接（去掉前导点），含 realpath。 */
function rootCandidates(skillMDPath: string): Set<string> {
  const out = new Set<string>();
  const paths = [dirname(skillMDPath)];
  try {
    paths.push(dirname(realpathSync(skillMDPath)));
  } catch { /* 断链只用原路径 */ }
  for (const p of paths) {
    const segs = p.split(sep).filter(Boolean).map((s) => s.replace(/^\./, ''));
    for (let i = 0; i < segs.length; i += 1) {
      out.add(segs[i]);
      if (i + 1 < segs.length) out.add(`${segs[i]}-${segs[i + 1]}`);
    }
  }
  return out;
}

/**
 * 查 origin：侧车优先，frontmatter 次之，都没有则 private。
 * 侧车精确键优先；键对不上时（CortexOS 旧登记里有手写 root 标识，如 writing-standard-skills），
 * 在同名登记里找 root 标识出现在该 skill 路径上的那一条，唯一命中才采用 —— 同名不同 root 不串号。
 */
export function originFor(skill: { name: string; path: string; origin?: string }, origins: Record<string, OriginEntry>): string {
  const exact = origins[originKey(skill.name, skillRootOf(skill.path))];
  if (exact?.origin) return exact.origin;
  const sameName = Object.values(origins).filter((e) => e.skill === skill.name && e.origin);
  if (sameName.length) {
    const candidates = rootCandidates(skill.path);
    const hits = sameName.filter((e) => candidates.has(String(e.root ?? '')));
    if (hits.length === 1) return hits[0].origin;
  }
  const fm = String(skill.origin ?? '').trim();
  return fm || 'private';
}

/** 把 origin 侧车与 scope 登记表叠加到扫描结果上（与 cs skill list --json 同口径）。 */
export function applySkillRegistries(result: ScanResult): ScanResult {
  const origins = loadOrigins().origins;
  const scopes = scopeIndex(loadScopeFile());
  for (const s of result.skills) {
    s.origin = originFor(s, origins);
    s.scope = resolveSkillScope(s.scope, s.name, scopes)[0];
  }
  return result;
}

export function sortedEntries(reg: OriginRegistry): OriginEntry[] {
  return Object.values(reg.origins).sort((a, b) => {
    if (a.skill !== b.skill) return a.skill < b.skill ? -1 : 1;
    return a.root < b.root ? -1 : a.root > b.root ? 1 : 0;
  });
}

/** 标记一条 origin。非法 origin 抛错。 */
export function setOrigin(reg: OriginRegistry, skill: { name: string; path: string }, origin: string, updated = nowUTCStamp()): OriginEntry {
  validateOrigin(origin);
  const root = skillRootOf(skill.path);
  const entry: OriginEntry = { skill: skill.name, root: originRootID(root), path: '', origin, updated };
  reg.origins[originKey(skill.name, root)] = entry;
  return entry;
}

// ── 批量导入计划（cs skill origin import 同款判定）────────────────────────────

export interface ImportPlan {
  skill: string;
  root: string;
  origin: string;
  note: string;
}

interface ImportRule {
  namePrefix?: string;
  nameExact?: string;
  origin: string;
  note: string;
}

/** 显式规则表（先到先得）。 */
export const IMPORT_RULES: ImportRule[] = [
  { namePrefix: 'agency-', origin: 'opensource:msitarzewski/agency-agents', note: 'DSH installer 装入的 agency-agents 上游 skill（只读，不 bump 版本）' },
  { nameExact: 'image', origin: 'managed:local', note: '自写的 museav 出图 skill' },
  { nameExact: 'last30days', origin: 'opensource:mvanhorn/last30days-skill', note: 'frontmatter homepage 指向 GitHub 上游' },
];

export function originFromLockEntry(source: string, sourceType: string, sourceURL: string): [string, string] {
  if (sourceType === 'github') {
    if ((source.match(/\//g) ?? []).length !== 1 || source.startsWith('http')) return ['', ''];
    return [`opensource:${source}`, `锁文件来源: ${source} (${sourceURL})`];
  }
  if (sourceType === 'well-known') {
    if (source === 'open.feishu.cn') return ['opensource:larksuite/lark-cli', `锁文件 well-known 来源: ${sourceURL}`];
    if ((source.match(/\//g) ?? []).length === 1) return [`opensource:${source}`, `锁文件 well-known 来源: ${sourceURL}`];
  }
  return ['', ''];
}

/** 读安装来源索引（~/.agents/.skill-lock.json 与 .ai-skills-install.json）。查不到就是查不到，不猜。 */
export function lockIndex(home = process.env.HOME ?? ''): Map<string, { origin: string; note: string }> {
  const out = new Map<string, { origin: string; note: string }>();
  if (!home) return out;
  const lockPath = join(home, '.agents', '.skill-lock.json');
  if (existsSync(lockPath)) {
    let lock: { skills?: Record<string, { source?: string; sourceType?: string; sourceUrl?: string }> };
    try {
      lock = JSON.parse(readFileSync(lockPath, 'utf8'));
    } catch (error) {
      throw new Error(`解析 skill 锁文件失败（${lockPath}）: ${(error as Error).message}`);
    }
    for (const [name, item] of Object.entries(lock.skills ?? {})) {
      const [origin, note] = originFromLockEntry(item.source ?? '', item.sourceType ?? '', item.sourceUrl ?? '');
      if (origin) out.set(name, { origin, note });
    }
  }
  // npm 包安装记录在 skills 目录里；兼容另一种位置（~/.agents/ 下）。
  for (const npmPath of [join(home, '.agents', 'skills', '.ai-skills-install.json'), join(home, '.agents', '.ai-skills-install.json')]) {
    if (!existsSync(npmPath)) continue;
    try {
      const npm = JSON.parse(readFileSync(npmPath, 'utf8')) as { package?: string; skills?: Record<string, { version?: string }> };
      const pkg = String(npm.package ?? '').trim();
      if (pkg) {
        // 公开性无法从安装记录判断，默认按私有仓自维护记（managed:<包名>）。
        for (const [name, item] of Object.entries(npm.skills ?? {})) {
          const ver = item?.version ? ` v${item.version}` : '';
          out.set(name, { origin: `managed:${pkg}`, note: `npm 包 ${pkg}${ver} 装入（~/.agents/.ai-skills-install.json）` });
        }
      }
    } catch { /* 解析失败按无记录处理，与 Go 一致 */ }
    break;
  }
  return out;
}

/** skill 目录是否软链到自有 git 仓：是则 managed:<仓名>。 */
export function managedForSymlink(dir: string): [string, string] {
  let probe: string;
  try {
    probe = realpathSync(dir);
  } catch {
    return ['', ''];
  }
  for (let i = 0; i < 6; i += 1) {
    const gitPath = join(probe, '.git');
    let exists = false;
    try {
      lstatSync(gitPath);
      exists = true;
    } catch { /* 无 .git */ }
    if (exists) {
      const name = repoNameFromGit(probe, gitPath);
      return name ? [`managed:${name}`, `软链到本地 git 仓: ${probe}`] : ['', ''];
    }
    const parent = dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  return ['', ''];
}

/** 纯计划：给一组 skill + 锁文件索引 → 每个 skill 的 origin。不写盘。 */
export function planOrigins(skills: Array<{ name: string; path: string }>, lock?: Map<string, { origin: string; note: string }>): ImportPlan[] {
  return skills.map((s) => {
    let origin = '';
    let note = '';
    for (const rule of IMPORT_RULES) {
      if ((rule.nameExact && s.name === rule.nameExact) || (rule.namePrefix && s.name.startsWith(rule.namePrefix))) {
        ({ origin, note } = rule);
        break;
      }
    }
    if (!origin && lock?.has(s.name)) ({ origin, note } = lock.get(s.name)!);
    if (!origin) [origin, note] = managedForSymlink(dirname(s.path));
    if (!origin) {
      origin = 'managed:local';
      note = '来源依据不足（未查到锁文件/软链线索），按本地自维护登记，待人工确认';
    }
    return { skill: s.name, root: skillRootOf(s.path), origin, note };
  });
}

export function applyPlans(reg: OriginRegistry, plans: ImportPlan[], updated = nowUTCStamp()): void {
  for (const p of plans) {
    reg.origins[`${p.skill}@${originRootID(p.root)}`] = {
      skill: p.skill, root: originRootID(p.root), path: '', origin: p.origin, note: p.note, updated,
    };
  }
}

export const ORIGIN_KINDS: OriginKind[] = ['private', 'managed', 'opensource', 'unknown'];

export function countKinds(origins: string[]): Record<OriginKind, number> {
  const counts: Record<OriginKind, number> = { private: 0, managed: 0, opensource: 0, unknown: 0 };
  for (const o of origins) counts[originKind(o)] += 1;
  return counts;
}

/**
 * 从 CortexOS registry/skill-origins.json 一次性导入（只读旧文件，不删）。
 * 本地已有同键条目保留本地值（迁移后 skillhub 是真源）；非法 origin 跳过并列出。
 */
export function importLegacyOrigins(target: OriginRegistry, legacy: OriginRegistry): { added: string[]; kept: string[]; invalid: string[] } {
  const added: string[] = [];
  const kept: string[] = [];
  const invalid: string[] = [];
  for (const [key, entry] of Object.entries(legacy.origins ?? {})) {
    try {
      validateOrigin(String(entry?.origin ?? ''));
    } catch {
      invalid.push(key);
      continue;
    }
    if (target.origins[key]) {
      kept.push(key);
      continue;
    }
    target.origins[key] = { ...entry, path: String(entry.path ?? '') };
    added.push(key);
  }
  return { added, kept, invalid };
}
