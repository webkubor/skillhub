/**
 * list / show / search / init：Agent 日常找 skill、读 skill、建 skill 的入口。
 * 2026-12-04 自 CortexOS cmd/skill.go 迁入（webkubor/skillhub#7），输出格式与 `cs skill` 一致，
 * CortexOS 的 `cs skill list|show|search|init` 原样转发到这里。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { validateSkillName } from './contract.js';
import type { ScanResult, SkillRecord } from './types.js';

const C = (code: string, s: string, color: boolean) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);

function shortDesc(desc: string, max = 80): string {
  const one = desc.replace(/\s+/g, ' ').trim();
  return [...one].length > max ? [...one].slice(0, max).join('') + '…' : one;
}

export function findSkill(result: ScanResult, name: string): SkillRecord | undefined {
  return result.skills.find((s) => s.name === name);
}

export function renderList(result: ScanResult, opts: { color: boolean; plain: boolean; scope?: string }): string {
  let skills = result.skills;
  if (opts.scope) skills = skills.filter((s) => (opts.scope === 'personal' ? s.scope !== 'company' : s.scope === opts.scope));
  if (opts.plain) return skills.map((s) => s.name).join('\n') + (skills.length ? '\n' : '');
  const byCat = new Map<string, SkillRecord[]>();
  for (const s of skills) byCat.set(s.category, [...(byCat.get(s.category) ?? []), s]);
  const cats = [...byCat.keys()].sort((a, b) => {
    if ((a === 'uncategorized') !== (b === 'uncategorized')) return a === 'uncategorized' ? 1 : -1;
    const d = byCat.get(b)!.length - byCat.get(a)!.length;
    return d !== 0 ? d : a.localeCompare(b);
  });
  const noVer = skills.filter((s) => !s.version).length;
  const company = skills.filter((s) => s.scope === 'company').length;
  const lines = [`\n🧩 ${C('1', `可用 Skills (${skills.length})`, opts.color)}  — 看全文: skillhub show <name>`];
  if (company) lines.push(`   ${C('35', `${company} 个公司技能（🏢 永不发布）`, opts.color)}`);
  if (noVer) lines.push(`   ${C('33', `${noVer} 个没有 version`, opts.color)}（skillhub validate <dir> 查明细）`);
  if (result.broken.length) lines.push(`   ${C('31', `${result.broken.length} 个 SKILL.md 被跳过`, opts.color)}（格式坏了，没计入——skillhub list --broken 看明细）`);
  for (const c of cats) {
    const group = byCat.get(c)!;
    lines.push(`\n  ${C('1', c, opts.color)} ${C('2', `(${group.length})`, opts.color)}`);
    for (const s of group) {
      const ver = s.version ?? C('33', '—', opts.color);
      const desc = (s.scope === 'company' ? C('35', '🏢', opts.color) + ' ' : '') + shortDesc(s.description);
      lines.push(`    ${C('36', s.name.padEnd(26), opts.color)} ${C('2', String(ver).padEnd(8), opts.color)} ${desc}`);
    }
  }
  return lines.join('\n') + '\n\n';
}

export function listJson(result: ScanResult, origins?: (s: SkillRecord) => string): string {
  return JSON.stringify({
    count: result.skills.length,
    skills: result.skills.map((s) => ({ ...s, version: s.version ?? '', origin: origins ? origins(s) : s.origin })),
    skipped: result.broken,
  });
}

export function searchSkills(result: ScanResult, keyword: string): SkillRecord[] {
  const kw = keyword.toLowerCase();
  return result.skills.filter((s) => `${s.name} ${s.description}`.toLowerCase().includes(kw));
}

export function renderSearch(hits: SkillRecord[], keyword: string, opts: { color: boolean; plain: boolean }): string {
  if (!hits.length) return `没有匹配 '${keyword}' 的 skill\n`;
  if (opts.plain) return hits.map((s) => s.name).join('\n') + '\n';
  return `\n🔍 ${C('1', `匹配 '${keyword}' (${hits.length})`, opts.color)}\n` +
    hits.map((s) => `  ${C('36', s.name, opts.color)} — ${shortDesc(s.description)}`).join('\n') + '\n\n';
}

export function readSkillBody(skill: SkillRecord): string {
  return readFileSync(skill.path, 'utf8');
}

/** 从模板创建新 Skill（目录建在 cwd 下）。 */
export function initSkill(name: string, opts: { cwd: string; author: string; category: string; today?: string }): string[] {
  validateSkillName(name);
  const dir = join(opts.cwd, name);
  if (existsSync(dir)) throw new Error(`目录已存在: ${dir}`);
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  mkdirSync(join(dir, 'evals'), { recursive: true });
  const md = [
    '---', `name: ${name}`, 'version: "0.1.0"', 'description: "一句话定位。触发条件: ... 触发词: A、B、C。"', 'license: MIT',
    `author: ${opts.author}`, `category: ${opts.category}`, 'platforms: [linux, macos]', 'metadata:', '  openclaw:',
    `    tags: [${opts.category}]`, '    requires:', '      env: []', '      bins: []', '---', '',
    `# ${name}`, '', '> 规范提示：SKILL.md 只保留当前有效状态的最新指令；历史版本记录请放入 CHANGELOG.md，避免正文膨胀。', '',
    '## 概述', '', '2-3 句话说明这个 Skill 做什么。', '', '## 触发条件', '', '- 用户说"xxx"', '- 关键词匹配到 A、B、C', '',
    '## 快速开始', '', '```bash', 'command --help', '```', '', '## 使用说明', '', '...', '', '## 环境要求', '', '- 无', '',
    '## 相关 Skills', '', '- 无', '',
  ].join('\n');
  const skillMD = join(dir, 'SKILL.md');
  writeFileSync(skillMD, md);
  const evalFile = join(dir, 'evals', 'evals.json');
  writeFileSync(evalFile, JSON.stringify({ skill_name: name, cases: [{ id: 'case-1', prompt: '典型测试请求示例', expected_output: '期望交付物或行为', should_trigger: true }] }, null, 2) + '\n');
  const changelog = join(dir, 'CHANGELOG.md');
  writeFileSync(changelog, `# Changelog\n\n## 0.1.0 (${opts.today ?? new Date().toISOString().slice(0, 10)})\n- 初始创建\n`);
  return [skillMD, evalFile, changelog];
}
