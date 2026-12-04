/**
 * skillhub validate：校验 SKILL.md 是否符合 Skill 规范。
 *
 * 2026-12-04 从 CortexOS cmd/skill.go 的 validate 子命令迁入（skillhub#7）。
 * 阻断判据只有一份：contract.ts 的 validateManifest；这里的黄灯只留真正非阻断的那类。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { parseManifestFromPath, validateManifest } from './contract.js';
import { resolveSkillTarget } from './bump.js';

export interface ValidateResult {
  path: string;
  name: string;
  errors: string[];
  warnings: string[];
  passed: boolean;
}

/** 只管 license。version 的缺失与格式已由 validateManifest 判为阻断错误。 */
export function checkRecommendedFields(fm: { license?: string }): string[] {
  return fm.license ? [] : ['建议添加 license 字段（如 MIT）'];
}

/** 检查同级是否缺少 README.md / LICENSE / evals。 */
export function checkAdjacentFiles(dir: string): string[] {
  const warns: string[] = [];
  if (!existsSync(join(dir, 'README.md'))) warns.push('建议添加 README.md（用于产品页展示与使用者说明）');
  if (!existsSync(join(dir, 'LICENSE'))) warns.push('建议添加 LICENSE 文件');
  if (!existsSync(join(dir, 'evals'))) warns.push('建议添加 evals/ 评测集（如 evals.json）用于版本防退化校验');
  return warns;
}

const CHANGELOG_KEYWORDS = ['更新日志', '版本历史', 'changelog', 'release notes', '变更记录'];

/** 正文质量：必须有 # 标题；不应在正文堆砌版本历史（持续消耗 Token）。 */
export function checkSkillBody(path: string): string[] {
  let text: string;
  try { text = readFileSync(path, 'utf8'); } catch { return []; }
  let inFM = false;
  let hasH1 = false;
  let hasChangelog = false;
  for (const line of text.split(/\r?\n/)) {
    if (line === '---') {
      inFM = !inFM;
      continue;
    }
    if (inFM) continue;
    const trimmed = line.trim();
    if (line.startsWith('# ') && !line.startsWith('# Skill')) hasH1 = true;
    if (trimmed.startsWith('#')) {
      const lower = trimmed.toLowerCase();
      if (CHANGELOG_KEYWORDS.some((kw) => lower.includes(kw))) hasChangelog = true;
    }
  }
  const warns: string[] = [];
  if (!hasH1) warns.push('建议正文以 # 标题开头');
  if (hasChangelog) {
    warns.push('正文中疑似包含版本历史/更新日志：历史记录应存放在 CHANGELOG.md 或 git tags，避免在 Agent 运行时持续消耗上下文 Token');
  }
  return warns;
}

export function validateSkill(path: string): ValidateResult {
  const dir = dirname(path);
  const r: ValidateResult = { path, name: basename(dir), errors: [], warnings: [], passed: false };
  let manifest;
  try {
    manifest = parseManifestFromPath(path);
  } catch (err) {
    r.errors.push((err as Error).message);
    return r;
  }
  r.name = manifest.name;
  r.errors.push(...validateManifest(manifest));
  if (manifest.legacyRequires) r.warnings.push('使用旧版 metadata.requires；建议迁移至 metadata.openclaw.requires');
  r.warnings.push(...checkRecommendedFields({ license: manifest.license }));
  r.warnings.push(...checkAdjacentFiles(dir));
  r.warnings.push(...checkSkillBody(path));
  r.passed = r.errors.length === 0;
  return r;
}

function walkSkillFiles(root: string, out: string[]): void {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const full = join(root, entry.name);
    if (entry.isDirectory()) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      walkSkillFiles(full, out);
    } else if (entry.name === 'SKILL.md') {
      out.push(full);
    }
  }
}

/**
 * 收集要校验的 SKILL.md：目录递归、单个 SKILL.md；路径不存在时按 Skill 名在扫描根里查。
 * 不给参数时校验当前目录。
 */
export async function collectValidateTargets(target = '.', roots: string[] = []): Promise<string[]> {
  let st;
  try { st = statSync(target); } catch { st = null; }
  if (!st) {
    try {
      return [(await resolveSkillTarget(target, roots)).path];
    } catch {
      throw new Error(`找不到目标: ${target}`);
    }
  }
  const files: string[] = [];
  if (st.isDirectory()) {
    try {
      walkSkillFiles(target, files);
    } catch (err) {
      throw new Error(`扫描 Skill 目录失败: ${(err as Error).message}`);
    }
  } else if (basename(target) === 'SKILL.md') {
    files.push(target);
  } else {
    throw new Error('校验目标必须是目录或 SKILL.md 文件');
  }
  if (files.length === 0) throw new Error(`目录 ${target} 下未找到 SKILL.md`);
  return files.sort();
}

export function renderValidate(r: ValidateResult): string {
  const lines = [`\n${r.passed ? '✅ 通过' : '❌ 不合规'}  ${r.name} (${r.path})`];
  for (const e of r.errors) lines.push(`  🔴 ${e}`);
  for (const w of r.warnings) lines.push(`  🟡 ${w}`);
  return `${lines.join('\n')}\n`;
}
