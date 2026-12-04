/**
 * `skillhub origin` 与 `skillhub scope` 子命令。
 *
 * origin 的子命令/位置参数/flag/退出码与 `cs skill origin` 保持一致（CortexOS 原样转发）：
 *   origin set <skill-name> <origin>      退出码 0；参数个数不对、origin 非法、找不到 skill → 1
 *   origin list [--json]                  JSON 单行：{count, entries, file}
 *   origin import [--dry-run]             按真实来源批量登记（显式规则 > 锁文件 > 软链 > managed:local）
 * skillhub 额外提供：
 *   origin import <legacy-file> [--dry-run]  从 CortexOS registry/skill-origins.json 一次性导入（只读旧文件）
 */
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  ORIGIN_KINDS, applyPlans, countKinds, importLegacyOrigins, loadOrigins, lockIndex,
  originsFilePath, planOrigins, saveOrigins, setOrigin, skillRootOf, sortedEntries,
  type OriginRegistry,
} from './origin.js';
import {
  SCOPE_COMPANY, SCOPE_PERSONAL, filterByScope, importScopes, loadScopeFile, resolveSkillScope,
  saveScopeFile, scopeGuard, scopeIndex, scopesFilePath, type ScopeFile,
} from './scope.js';
import { validateOrigin } from './contract.js';
import type { ScanResult } from './types.js';

export interface SubOpts {
  positionals: string[];
  json: boolean;
  flags: Record<string, string>;
}

type Load = () => Promise<ScanResult>;

const out = (s: string) => process.stdout.write(s.endsWith('\n') ? s : `${s}\n`);

class UsageError extends Error {}

function fail(error: unknown): void {
  process.stderr.write(`Error: ${(error as Error).message}\n`);
  process.exitCode = 1;
}

export const ORIGIN_HELP = `skillhub origin — skill 来源标记（private / managed:<repo> / opensource:<owner/name>）

  skillhub origin set <skill-name> <origin>       标记来源（写侧车，不改 SKILL.md）
  skillhub origin list [--json]                   列出侧车登记
  skillhub origin import [--dry-run]              按真实来源批量登记全部 skill
  skillhub origin import <legacy-file> [--dry-run] 从 CortexOS registry/skill-origins.json 一次性导入（只读旧文件）

登记文件：~/.config/skillhub/skill-origins.json（SKILLHUB_ORIGINS_FILE 覆盖）
`;

export const SCOPE_HELP = `skillhub scope — skill 公司边界（company | personal | 未归类）

  skillhub scope list [--scope company|personal|unclassified] [--json]
  skillhub scope set <skill-name> company|personal [--note <reason>]
  skillhub scope check <skill-name>               出口门禁：公司技能/公司痕迹/publish: never 拦下（退出码 1）
  skillhub scope import <legacy-file> [--dry-run] 从 CortexOS var/skill-scopes.json 一次性导入（只读旧文件）

裁决顺序：frontmatter scope: > 登记表 > 未归类
登记文件：~/.config/skillhub/skill-scopes.json（SKILLHUB_SCOPES_FILE 覆盖）
`;

export async function runOrigin(opts: SubOpts, load: Load): Promise<void> {
  const [sub, ...args] = opts.positionals;
  try {
    if (!sub) {
      out(ORIGIN_HELP);
      return;
    }
    if (sub === 'set') return await originSet(args, load);
    if (sub === 'list') return originList(opts.json);
    if (sub === 'import') return await originImport(args, opts.flags['dry-run'] === 'true', load);
    throw new UsageError(`unknown command "${sub}" for "skillhub origin"\n${ORIGIN_HELP}`);
  } catch (error) {
    fail(error);
  }
}

async function originSet(args: string[], load: Load): Promise<void> {
  if (args.length !== 2) throw new UsageError(`accepts 2 arg(s), received ${args.length}\nusage: skillhub origin set <skill-name> <origin>`);
  const name = args[0].trim();
  const origin = args[1].trim();
  // 先校验 origin，再扫描：非法值不该等一轮全盘扫描才报错。
  validateOrigin(origin);
  const reg = loadOrigins();
  const result = await load();
  const target = result.skills.find((s) => s.name === name);
  if (!target) throw new Error(`未找到 skill ${JSON.stringify(name)}（skillhub scan 看现有 skill）`);
  setOrigin(reg, target, origin);
  saveOrigins(reg);
  out(`✅ 已标记 ${target.name} → ${origin}`);
  out(`   侧车: ${originsFilePath()}`);
  out(`   root: ${skillRootOf(target.path)}`);
}

function originList(json: boolean): void {
  const reg = loadOrigins();
  const entries = sortedEntries(reg);
  if (json) {
    out(JSON.stringify({ count: entries.length, entries, file: originsFilePath() }));
    return;
  }
  if (entries.length === 0) {
    out(`（origin 侧车还没有记录：${originsFilePath()}）`);
    return;
  }
  out(`\n🏷  skill 来源标记（${entries.length} 条）`);
  for (const e of entries) out(`  ${e.skill.padEnd(34)} ${e.origin.padEnd(42)} ${e.root}`);
  out('');
}

function kindLines(origins: string[], skipZero: boolean): string[] {
  const counts = countKinds(origins);
  return ORIGIN_KINDS.filter((k) => !skipZero || counts[k] > 0).map((k) => `   ${k.padEnd(12)} ${counts[k]}`);
}

async function originImport(args: string[], dryRun: boolean, load: Load): Promise<void> {
  if (args.length > 1) throw new UsageError('usage: skillhub origin import [<legacy-file>] [--dry-run]');
  if (args.length === 1) return originImportLegacy(args[0], dryRun);

  const result = await load();
  const plans = planOrigins(result.skills, lockIndex());
  const origins = plans.map((p) => p.origin);
  if (dryRun) {
    out(`（dry-run）将登记 ${plans.length} 个 skill，不写盘`);
    for (const l of kindLines(origins, false)) out(l);
    return;
  }
  const reg = loadOrigins();
  applyPlans(reg, plans);
  saveOrigins(reg);
  out(`✅ 已登记 ${plans.length} 个 skill 的 origin（侧车: ${originsFilePath()}）`);
  for (const l of kindLines(origins, true)) out(l);
}

function readLegacyJSON<T>(path: string, what: string): T {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    throw new Error(`读旧${what}失败（${path}）: ${(error as Error).message}`);
  }
  try {
    return JSON.parse(raw) as T;
  } catch (error) {
    throw new Error(`旧${what}解析失败（${path}）: ${(error as Error).message}`);
  }
}

function originImportLegacy(path: string, dryRun: boolean): void {
  const legacy = readLegacyJSON<OriginRegistry>(path, ' origin 登记');
  const reg = loadOrigins();
  const r = importLegacyOrigins(reg, legacy);
  const head = dryRun ? '（dry-run）不写盘，' : '';
  if (!dryRun && r.added.length) saveOrigins(reg);
  out(`${head}从 ${path} 导入 origin：新增 ${r.added.length}，本地已有保留 ${r.kept.length}，非法跳过 ${r.invalid.length}`);
  out(`   侧车: ${originsFilePath()}`);
  for (const k of r.invalid) out(`   非法 origin 跳过: ${k}`);
}

// ── scope ─────────────────────────────────────────────────────────────────────

export async function runScope(opts: SubOpts, load: Load): Promise<void> {
  const [sub, ...args] = opts.positionals;
  try {
    if (!sub) {
      out(SCOPE_HELP);
      return;
    }
    if (sub === 'list') return await scopeList(opts, load);
    if (sub === 'set') return scopeSet(args, opts.flags.note ?? '');
    if (sub === 'check') return await scopeCheck(args, load);
    if (sub === 'import') return scopeImport(args, opts.flags['dry-run'] === 'true');
    throw new UsageError(`unknown command "${sub}" for "skillhub scope"\n${SCOPE_HELP}`);
  } catch (error) {
    fail(error);
  }
}

async function scopeList(opts: SubOpts, load: Load): Promise<void> {
  const result = await load();
  const skills = filterByScope(result.skills, opts.flags.scope ?? '');
  const rows = skills.map((s) => ({ name: s.name, scope: s.scope, origin: s.origin, path: s.path }));
  if (opts.json) {
    out(JSON.stringify({ count: rows.length, skills: rows, file: scopesFilePath() }));
    return;
  }
  const counts = { company: 0, personal: 0, unclassified: 0 };
  for (const r of rows) counts[(r.scope || 'unclassified') as keyof typeof counts] += 1;
  out(`skills: ${rows.length}  company=${counts.company} personal=${counts.personal} unclassified=${counts.unclassified}`);
  for (const r of rows) out(`  ${r.name.padEnd(34)} ${(r.scope || '-').padEnd(10)} ${r.origin}`);
}

function scopeSet(args: string[], note: string): void {
  if (args.length !== 2) throw new UsageError(`accepts 2 arg(s), received ${args.length}\nusage: skillhub scope set <skill-name> company|personal`);
  const name = args[0].trim();
  const scope = args[1].trim().toLowerCase();
  if (scope !== SCOPE_COMPANY && scope !== SCOPE_PERSONAL) throw new Error(`scope 只接受 company | personal，收到 ${JSON.stringify(args[1])}`);
  const file = loadScopeFile();
  const existing = file.skills.find((e) => e.name === name);
  if (existing) {
    existing.scope = scope;
    if (note) existing.reason = note;
  } else {
    file.skills.push(note ? { name, scope, reason: note } : { name, scope });
  }
  saveScopeFile(file);
  out(`已登记 ${name} → ${scope}`);
  out(`   登记表: ${scopesFilePath()}`);
}

async function scopeCheck(args: string[], load: Load): Promise<void> {
  if (args.length !== 1) throw new UsageError(`accepts 1 arg(s), received ${args.length}\nusage: skillhub scope check <skill-name>`);
  const result = await load();
  const skill = result.skills.find((s) => s.name === args[0]);
  if (!skill) throw new Error(`未找到 skill ${JSON.stringify(args[0])}（skillhub scan 看现有 skill）`);
  const index = scopeIndex(loadScopeFile());
  const blocked = scopeGuard(skill.path, dirname(skill.path), skill.name, index);
  if (blocked) {
    process.stderr.write(`${blocked}\n`);
    process.exitCode = 1;
    return;
  }
  // skill.scope 已叠加登记表；这里重算一次只为展示原因来源一致。
  const [scope] = resolveSkillScope(skill.scope, skill.name, index);
  out(`放行：${skill.name}（scope: ${scope || '未归类'}，无公司痕迹或已显式 personal）`);
}

function scopeImport(args: string[], dryRun: boolean): void {
  if (args.length !== 1) throw new UsageError('usage: skillhub scope import <legacy-file> [--dry-run]');
  const legacy = readLegacyJSON<ScopeFile>(args[0], ' scope 登记表');
  const file = loadScopeFile();
  const r = importScopes(file, legacy);
  if (!dryRun && r.added.length) saveScopeFile(file);
  out(`${dryRun ? '（dry-run）不写盘，' : ''}从 ${args[0]} 导入 scope：新增 ${r.added.length}，本地已有保留 ${r.kept.length}，非法跳过 ${r.invalid.length}`);
  out(`   登记表: ${scopesFilePath()}`);
  for (const n of r.invalid) out(`   非法 scope 跳过: ${n}`);
}
