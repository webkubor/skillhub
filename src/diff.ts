/**
 * Skill 与基线快照的差异比对：文件增删改、SKILL.md Token 变化、行级简易 diff。
 *
 * 2026-12-04 从 CortexOS internal/skill/diff.go 迁入（webkubor/skillhub#7）。
 * Token 估算口径与 diff 算法逐行照搬，保证 cs 转发前后输出一致。
 */
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { computeDirectoryHash, extractNameLine, extractVersion, type FileEntry } from './snapshot.js';

export interface FileDiff {
  path: string;
  old_size: number;
  new_size: number;
  diff_text?: string;
}

export interface DiffResult {
  skill_name: string;
  baseline_dir: string;
  target_dir: string;
  baseline_version: string;
  target_version: string;
  baseline_tokens: number;
  target_tokens: number;
  token_delta: number;
  token_delta_pct: number;
  added_files: string[] | null;
  deleted_files: string[] | null;
  modified_files: FileDiff[] | null;
}

const HAN = /\p{Script=Han}/u;
const ASCII_SPACE = new Set([0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20]);

/**
 * 估算 Prompt Token：汉字与全角标点约 1.5，ASCII 非空白约 4 字符 1 个，其余字符各 1 个，向上取整。
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let ascii = 0;
  let other = 0;
  for (const ch of text) {
    const r = ch.codePointAt(0) ?? 0;
    if (HAN.test(ch) || (r >= 0x3000 && r <= 0x303f) || (r >= 0xff00 && r <= 0xffef)) cjk += 1;
    else if (r <= 0x7f) {
      if (!ASCII_SPACE.has(r)) ascii += 1;
    } else other += 1;
  }
  return Math.ceil(cjk * 1.5 + ascii / 4 + other);
}

const byStr = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function readText(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}

/** 对比基线目录与目标目录的文件与 Token 差异。 */
export function compareSkillDirectories(baselineDir: string, targetDir: string): DiffResult {
  let baseFiles: FileEntry[];
  let targetFiles: FileEntry[];
  try {
    baseFiles = computeDirectoryHash(baselineDir).files;
  } catch (err) {
    throw new Error(`读取基线目录失败: ${(err as Error).message}`);
  }
  try {
    targetFiles = computeDirectoryHash(targetDir).files;
  } catch (err) {
    throw new Error(`读取目标目录失败: ${(err as Error).message}`);
  }
  const baseMap = new Map(baseFiles.map((f) => [f.path, f]));
  const targetMap = new Map(targetFiles.map((f) => [f.path, f]));

  const added: string[] = [];
  const deleted: string[] = [];
  const modified: FileDiff[] = [];
  for (const [path, t] of targetMap) {
    const b = baseMap.get(path);
    if (!b) added.push(path);
    else if (b.hash !== t.hash) {
      const oldText = readText(join(baselineDir, ...path.split('/')));
      const newText = readText(join(targetDir, ...path.split('/')));
      const diffText = computeSimpleDiff(path, oldText, newText);
      modified.push({ path, old_size: b.size, new_size: t.size, ...(diffText ? { diff_text: diffText } : {}) });
    }
  }
  for (const path of baseMap.keys()) if (!targetMap.has(path)) deleted.push(path);
  added.sort(byStr);
  deleted.sort(byStr);
  modified.sort((a, b) => byStr(a.path, b.path));

  const targetContent = readText(join(targetDir, 'SKILL.md'));
  const baseContent = readText(join(baselineDir, 'SKILL.md'));
  const baselineTokens = estimateTokens(baseContent);
  const targetTokens = estimateTokens(targetContent);
  const delta = targetTokens - baselineTokens;
  return {
    skill_name: extractNameLine(targetContent) || basename(targetDir),
    baseline_dir: baselineDir,
    target_dir: targetDir,
    baseline_version: extractVersion(baseContent),
    target_version: extractVersion(targetContent),
    baseline_tokens: baselineTokens,
    target_tokens: targetTokens,
    token_delta: delta,
    token_delta_pct: baselineTokens > 0 ? (delta / baselineTokens) * 100 : 0,
    // Go 的 nil 切片序列化为 null，保持 JSON 形状一致。
    added_files: added.length ? added : null,
    deleted_files: deleted.length ? deleted : null,
    modified_files: modified.length ? modified : null,
  };
}

/** 简易 unified diff：逐行比较，向前 10 行内贪心找下一处相同行（与 Go computeSimpleDiff 一致）。 */
export function computeSimpleDiff(filename: string, oldText: string, newText: string): string {
  const oldLines = oldText.replaceAll('\r\n', '\n').split('\n');
  const newLines = newText.replaceAll('\r\n', '\n').split('\n');
  const out = [`--- a/${filename}`, `+++ b/${filename}`];
  let i = 0;
  let j = 0;
  while (i < oldLines.length && j < newLines.length) {
    if (oldLines[i] === newLines[j]) {
      i += 1;
      j += 1;
      continue;
    }
    let foundInNew = -1;
    for (let k = j + 1; k < newLines.length && k < j + 10; k += 1) {
      if (oldLines[i] === newLines[k]) { foundInNew = k; break; }
    }
    let foundInOld = -1;
    for (let k = i + 1; k < oldLines.length && k < i + 10; k += 1) {
      if (newLines[j] === oldLines[k]) { foundInOld = k; break; }
    }
    if (foundInNew !== -1 && (foundInOld === -1 || foundInNew - j <= foundInOld - i)) {
      for (let idx = j; idx < foundInNew; idx += 1) out.push(`+${newLines[idx]}`);
      j = foundInNew;
    } else if (foundInOld !== -1) {
      for (let idx = i; idx < foundInOld; idx += 1) out.push(`-${oldLines[idx]}`);
      i = foundInOld;
    } else {
      out.push(`-${oldLines[i]}`, `+${newLines[j]}`);
      i += 1;
      j += 1;
    }
  }
  for (; i < oldLines.length; i += 1) {
    if (oldLines[i] !== '' || i < oldLines.length - 1) out.push(`-${oldLines[i]}`);
  }
  for (; j < newLines.length; j += 1) {
    if (newLines[j] !== '' || j < newLines.length - 1) out.push(`+${newLines[j]}`);
  }
  return out.join('\n');
}
