/**
 * Skill 版本号纯函数：bump 计算、从 SKILL.md 提取/改写 version。
 *
 * 2026-12-04 从 CortexOS internal/skill/version.go 迁入（skillhub#7）。
 * SemVer 判据只用 contract.ts 的 parseSemVer，不另写一份。
 */
import { FRONTMATTER_BLOCK, parseSemVer } from './contract.js';

const FRONTMATTER_INDEXED = new RegExp(FRONTMATTER_BLOCK.source, 'd');
const TOP_LEVEL_VERSION = /^version:\s*["']?([^"'\s#]+)["']?(\s*#.*)?$/m;
const METADATA_VERSION = /^([ \t]+version:\s*)["']?([^"'\s#]+)["']?(\s*#.*)?$/m;

function formatSemVer(v: string): string {
  const { major, minor, patch, prerelease } = parseSemVer(v);
  return prerelease ? `${major}.${minor}.${patch}-${prerelease}` : `${major}.${minor}.${patch}`;
}

/**
 * 根据当前版本和 bump 类型计算新版本号。
 * bumpType 支持 patch / minor / major，或直接给合法的目标版本号（如 1.2.0）。
 */
export function bumpVersion(current: string, bumpType: string): string {
  const type = String(bumpType ?? '').trim().toLowerCase();
  try {
    return formatSemVer(type);
  } catch { /* 不是版本号，按升级类型处理 */ }

  let cur;
  try {
    cur = parseSemVer(current);
  } catch (err) {
    throw new Error(`当前版本无效: ${(err as Error).message}`);
  }
  switch (type) {
    case 'patch': return `${cur.major}.${cur.minor}.${cur.patch + 1}`;
    case 'minor': return `${cur.major}.${cur.minor + 1}.0`;
    case 'major': return `${cur.major + 1}.0.0`;
    default:
      throw new Error(`未知版本升级类型 "${type}" (支持 patch, minor, major 或直接指定具体 SemVer 目标)`);
  }
}

/** 从 SKILL.md 正文提取版本号：优先顶层 version，其次 metadata 下缩进的 version。 */
export function extractVersion(content: string): string | null {
  const fm = content.match(FRONTMATTER_BLOCK);
  if (!fm) return null;
  const top = fm[1].match(TOP_LEVEL_VERSION);
  if (top) return top[1].trim();
  const meta = fm[1].match(METADATA_VERSION);
  if (meta) return meta[2].trim();
  return null;
}

export interface VersionUpdate {
  updated: string;
  /** 改写前的版本号；原本没有 version 时为空串 */
  oldVersion: string;
}

/** 改写 SKILL.md 内容里的版本号，保留其他字段和排版。 */
export function updateSkillVersion(content: string, newVersion: string): VersionUpdate {
  parseSemVer(newVersion);
  const fm = FRONTMATTER_INDEXED.exec(content);
  const span = fm?.indices?.[1];
  if (!fm || !span) {
    throw new Error('SKILL.md 缺少合法的 YAML frontmatter (必须以 --- 开头并以 --- 闭合)');
  }
  const [fmStart, fmEnd] = span;
  const fmContent = content.slice(fmStart, fmEnd);
  const splice = (newFM: string) => content.slice(0, fmStart) + newFM + content.slice(fmEnd);

  // 1. 替换顶层 version（与 Go ReplaceAllString 一致：全部同形行都改）
  const top = fmContent.match(TOP_LEVEL_VERSION);
  if (top) {
    const re = new RegExp(TOP_LEVEL_VERSION.source, 'gm');
    return { updated: splice(fmContent.replace(re, () => `version: "${newVersion}"`)), oldVersion: top[1] };
  }

  // 2. 替换 metadata 下缩进的 version，沿用第一处的缩进前缀
  const meta = fmContent.match(METADATA_VERSION);
  if (meta) {
    const indent = meta[1];
    const re = new RegExp(METADATA_VERSION.source, 'gm');
    return { updated: splice(fmContent.replace(re, () => `${indent}"${newVersion}"`)), oldVersion: meta[2] };
  }

  // 3. 原本没有版本号：插在最后一个 description/name 行之后，都没有就追加到 frontmatter 末尾
  const verLine = `version: "${newVersion}"`;
  const lines = fmContent.split('\n');
  let insertIndex = -1;
  lines.forEach((line, i) => {
    const t = line.trim();
    if (t.startsWith('description:') || t.startsWith('name:')) insertIndex = i + 1;
  });
  if (insertIndex !== -1) {
    lines.splice(insertIndex, 0, verLine);
    return { updated: splice(lines.join('\n')), oldVersion: '' };
  }
  return { updated: splice(`${fmContent.replace(/[\r\n]+$/, '')}\n${verLine}`), oldVersion: '' };
}
