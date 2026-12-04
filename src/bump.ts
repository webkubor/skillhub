/**
 * skillhub bump：升级 Skill 语义化版本（默认预览，--write 落地）。
 *
 * 2026-12-04 从 CortexOS cmd/skill_bump.go 迁入（skillhub#7）。
 * 参数与 `cs skill bump` 一致：<skill-name-or-path> [patch|minor|major|x.y.z] [--write|-w] [--initial x.y.z] [--json]。
 */
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseManifestFromPath, parseSemVer, validateSkillName } from './contract.js';
import { scanSkills } from './scan.js';
import { DEFAULT_ALLOWED_DUPLICATES, DEFAULT_EXCLUDES, DEFAULT_ROOTS } from './roots.js';
import { bumpVersion, extractVersion, updateSkillVersion } from './version.js';

export interface SkillTarget {
  /** SKILL.md 的路径 */
  path: string;
  name: string;
}

function manifestTarget(md: string): SkillTarget {
  const m = parseManifestFromPath(md);
  validateSkillName(m.name);
  return { path: md, name: m.name };
}

/** 先按路径（目录或 SKILL.md）解析，找不到再按 name 在扫描根里查。 */
export async function resolveSkillTarget(target: string, roots: string[] = []): Promise<SkillTarget> {
  let st;
  try { st = statSync(target); } catch { st = null; }
  if (st?.isDirectory()) {
    const md = join(target, 'SKILL.md');
    try { statSync(md); } catch { throw new Error(`目录 ${target} 中未找到 SKILL.md`); }
    return manifestTarget(md);
  }
  if (st && basename(target) === 'SKILL.md') return manifestTarget(target);

  const result = await scanSkills({
    roots: roots.length ? roots : DEFAULT_ROOTS,
    explicitSkill: target,
    excludePrefixes: DEFAULT_EXCLUDES,
    allowedDuplicates: DEFAULT_ALLOWED_DUPLICATES,
  });
  const hit = result.skills.find((s) => s.name === target);
  if (hit) return { path: hit.path, name: hit.name };
  throw new Error(`未找到 Skill: "${target}"（可提供 skill 名称或目录路径）`);
}

export interface BumpOptions {
  write?: boolean;
  initial?: string;
  roots?: string[];
}

export interface BumpResult {
  skill: string;
  path: string;
  previous_version: string;
  next_version: string;
  bump_type: string;
  written: boolean;
}

/** 已有版本又没给升级类型时，只报告当前版本（与 Go 一致，不算错误）。 */
export interface BumpCurrent {
  skill: string;
  path: string;
  current_version: string;
}

export async function runBump(target: string, bumpArg: string | undefined, opts: BumpOptions = {}): Promise<BumpResult | BumpCurrent> {
  const { path, name } = await resolveSkillTarget(target, opts.roots);
  let content: string;
  try {
    content = readFileSync(path, 'utf8');
  } catch (err) {
    throw new Error(`读取文件失败 ${path}: ${(err as Error).message}`);
  }
  const current = extractVersion(content) ?? '';
  const initial = opts.initial ?? '';

  let nextVer: string;
  let bumpType: string;
  if (!current) {
    if (!initial) throw new Error(`Skill "${name}" 尚未定义版本号。请使用 --initial 0.1.0 指定初始版本`);
    try { parseSemVer(initial); } catch (err) { throw new Error(`提供的初始版本号无效: ${(err as Error).message}`); }
    nextVer = initial;
    bumpType = 'initial';
  } else {
    if (bumpArg === undefined) {
      if (initial) throw new Error(`Skill "${name}" 已有版本 ${current}，不可使用 --initial。请指定 patch/minor/major`);
      return { skill: name, path, current_version: current };
    }
    bumpType = bumpArg.trim();
    nextVer = bumpVersion(current, bumpType);
  }

  let update;
  try {
    update = updateSkillVersion(content, nextVer);
  } catch (err) {
    throw new Error(`更新版本失败: ${(err as Error).message}`);
  }
  const write = Boolean(opts.write);
  if (write) {
    try {
      writeFileSync(path, update.updated);
    } catch (err) {
      throw new Error(`写入文件失败 ${path}: ${(err as Error).message}`);
    }
  }
  return { skill: name, path, previous_version: update.oldVersion, next_version: nextVer, bump_type: bumpType, written: write };
}

export function renderBump(r: BumpResult | BumpCurrent): string {
  if ('current_version' in r) {
    return `Skill: ${r.skill} (当前版本: ${r.current_version})\n用法: skillhub bump <skill> [patch|minor|major|x.y.z] [--write]\n`;
  }
  const action = r.written ? '✅ 已更新' : '预览';
  const prev = r.previous_version || '(未设置)';
  const lines = [
    `${action}：Skill '${r.skill}' ${prev} → ${r.next_version} (${r.bump_type})`,
    `   文件: ${r.path}`,
  ];
  if (!r.written) lines.push('   💡 确认后请加上 --write 或 -w 写入文件');
  return `${lines.join('\n')}\n`;
}
