/**
 * Skill 评测：静态触发词评测 + 依赖契约校验。
 *
 * 2026-12-04 从 CortexOS internal/skill/eval.go 与 cmd/skill_eval.go 迁入（skillhub#7）。
 * `cs skill eval` 会原样转发到 `skillhub eval`，所以 JSON 字段、null/省略规则、退出码都对齐 Go：
 * - dependency_checks / cases 为空时输出 null（Go nil slice）；errors 为空时省略（omitempty）。
 * - 评测通过退出 0；评测未通过、目标找不到、evals.json 结构错误都退出 1。
 */
import { readFileSync, statSync } from 'node:fs';
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path';
import { parseManifest, parseManifestFromPath, validateManifest, validateSkillName, type Manifest } from './contract.js';

export interface EvalCase {
  id: string;
  prompt: string;
  expected_output: string;
  should_trigger: boolean | null;
  expectations?: string[];
}

export interface EvalFile {
  skill_name: string;
  cases: EvalCase[];
}

export interface DependencyCheck {
  kind: 'bin' | 'env' | 'anyBin';
  name: string;
  passed: boolean;
  message?: string;
}

export interface CaseResult {
  id: string;
  prompt: string;
  should_trigger: boolean;
  trigger_match: boolean;
  passed: boolean;
  message?: string;
}

export interface EvalReport {
  skill_name: string;
  version: string;
  total_cases: number;
  passed_cases: number;
  dependency_checks: DependencyCheck[] | null;
  cases: CaseResult[] | null;
  errors?: string[];
  passed: boolean;
}

/** Go encoding/json 按大小写不敏感匹配字段名，且 DisallowUnknownFields 拒绝未知键。 */
function pickFields(obj: Record<string, unknown>, allowed: string[], where: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    const field = allowed.find((a) => a.toLowerCase() === key.toLowerCase());
    if (!field) throw new Error(`json: unknown field "${key}"${where}`);
    out[field] = value;
  }
  return out;
}

function decodeString(v: unknown, field: string): string {
  if (v == null) return '';
  if (typeof v !== 'string') throw new Error(`json: cannot unmarshal ${jsonKind(v)} into field ${field} of type string`);
  return v;
}

function jsonKind(v: unknown): string {
  if (Array.isArray(v)) return 'array';
  return typeof v === 'object' ? 'object' : typeof v;
}

/** 严格解码 evals.json，等价 Go 的 json.Decoder + DisallowUnknownFields。 */
export function decodeEvalFile(text: string): EvalFile {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new Error(`解析 evals.json 失败: ${(err as Error).message}`);
  }
  const file: EvalFile = { skill_name: '', cases: [] };
  if (raw == null) return file;
  try {
    if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`json: cannot unmarshal ${jsonKind(raw)} into Go value of type skill.EvalFile`);
    const top = pickFields(raw as Record<string, unknown>, ['skill_name', 'cases'], '');
    file.skill_name = decodeString(top.skill_name, 'EvalFile.skill_name');
    if (top.cases != null) {
      if (!Array.isArray(top.cases)) throw new Error(`json: cannot unmarshal ${jsonKind(top.cases)} into field EvalFile.cases of type []skill.EvalCase`);
      file.cases = top.cases.map((item) => {
        const c: EvalCase = { id: '', prompt: '', expected_output: '', should_trigger: null };
        if (item == null) return c;
        if (typeof item !== 'object' || Array.isArray(item)) throw new Error(`json: cannot unmarshal ${jsonKind(item)} into field EvalFile.cases of type skill.EvalCase`);
        const f = pickFields(item as Record<string, unknown>, ['id', 'prompt', 'expected_output', 'should_trigger', 'expectations'], ' in case');
        c.id = decodeString(f.id, 'EvalCase.id');
        c.prompt = decodeString(f.prompt, 'EvalCase.prompt');
        c.expected_output = decodeString(f.expected_output, 'EvalCase.expected_output');
        if (f.should_trigger != null) {
          if (typeof f.should_trigger !== 'boolean') throw new Error(`json: cannot unmarshal ${jsonKind(f.should_trigger)} into field EvalCase.should_trigger of type bool`);
          c.should_trigger = f.should_trigger;
        }
        if (f.expectations != null) {
          if (!Array.isArray(f.expectations)) throw new Error(`json: cannot unmarshal ${jsonKind(f.expectations)} into field EvalCase.expectations of type []string`);
          c.expectations = f.expectations.map((x) => decodeString(x, 'EvalCase.expectations'));
        }
        return c;
      });
    }
  } catch (err) {
    throw new Error(`解析 evals.json 失败: ${(err as Error).message}`);
  }
  return file;
}

function isExecutableFile(path: string): boolean {
  try {
    const st = statSync(path);
    return !st.isDirectory() && (st.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

/** 对齐 Go exec.LookPath：含 / 直接判定；否则逐个 PATH 目录找可执行文件，相对目录命中视为失败（ErrDot）。 */
export function lookPath(name: string): string | null {
  if (name.includes('/')) return isExecutableFile(name) ? name : null;
  for (const raw of (process.env.PATH ?? '').split(delimiter)) {
    const dir = raw === '' ? '.' : raw;
    const candidate = join(dir, name);
    if (isExecutableFile(candidate)) return isAbsolute(candidate) ? candidate : null;
  }
  return null;
}

export function checkManifestDependencies(manifest: Manifest): DependencyCheck[] {
  const results: DependencyCheck[] = [];
  const groups: Array<{ kind: 'bin' | 'env'; names: string[] }> = [
    { kind: 'bin', names: manifest.requires.bins ?? [] },
    { kind: 'env', names: manifest.requires.env ?? [] },
  ];
  for (const dep of groups) {
    for (const rawName of dep.names) {
      const name = rawName.trim();
      if (!name) {
        results.push({ kind: dep.kind, name, passed: false, message: '依赖名称不能为空' });
        continue;
      }
      if (dep.kind === 'bin') {
        const path = lookPath(name);
        results.push(path
          ? { kind: 'bin', name, passed: true, message: `已找到: ${path}` }
          : { kind: 'bin', name, passed: false, message: `系统 PATH 中未找到命令 ${JSON.stringify(name)}` });
        continue;
      }
      const value = process.env[name];
      if (value === undefined || value.trim() === '') {
        results.push({ kind: 'env', name, passed: false, message: `环境变量 ${JSON.stringify(name)} 未设置或为空` });
      } else {
        results.push({ kind: 'env', name, passed: true, message: '环境变量已就绪' });
      }
    }
  }
  // anyBins 是候选列表，任意一个可用即可，整组只出一条结论。
  const declared = manifest.requires.anyBins ?? [];
  const anyBins = declared.map((n) => n.trim()).filter(Boolean);
  if (anyBins.length !== declared.length) {
    results.push({ kind: 'anyBin', name: '', passed: false, message: 'anyBins 候选名称不能为空' });
  }
  if (anyBins.length > 0) {
    let found: string | null = null;
    for (const bin of anyBins) {
      found = lookPath(bin);
      if (found) break;
    }
    results.push(found
      ? { kind: 'anyBin', name: anyBins.join('|'), passed: true, message: `至少一个候选命令可用: ${found}` }
      : { kind: 'anyBin', name: anyBins.join('|'), passed: false, message: `候选命令均未找到: ${anyBins.join(', ')}` });
  }
  return results;
}

/** trigger 列表 + description 里「触发词: A、B、C」段落；去重保序。长度按 UTF-8 字节 >= 2（对齐 Go len）。 */
export function extractKeywords(description: string, triggers: string[]): string[] {
  const list: string[] = [];
  for (const t of triggers) {
    const s = t.trim();
    if (s) list.push(s.toLowerCase());
  }
  const idx = description.indexOf('触发词');
  if (idx !== -1) {
    let sub = description.slice(idx);
    const colon = sub.search(/[:：]/);
    if (colon !== -1) {
      sub = sub.slice(colon + 1);
      const period = sub.search(/[。;；\n]/);
      if (period !== -1) sub = sub.slice(0, period);
      for (const raw of sub.split(/[、,， /]/)) {
        const w = raw.trim().toLowerCase();
        if (Buffer.byteLength(w, 'utf8') >= 2) list.push(w);
      }
    }
  }
  return [...new Set(list)];
}

export function matchKeywords(prompt: string, keywords: string[]): boolean {
  const lower = prompt.toLowerCase();
  return keywords.some((kw) => lower.includes(kw));
}

function goQuote(s: string): string {
  return JSON.stringify(s);
}

function goList(xs: string[]): string {
  return `[${xs.join(' ')}]`;
}

/**
 * 执行 Skill 的评测集验证与依赖契约检查。
 * 找不到 evals.json / SKILL.md、evals.json 结构非法时抛错；其余问题写进报告 errors。
 */
export function evaluateSkill(skillDir: string): EvalReport {
  const evalPath = join(skillDir, 'evals', 'evals.json');
  let evalText: string;
  try {
    evalText = readFileSync(evalPath, 'utf8');
  } catch (err) {
    throw new Error(`找不到评测集文件 ${evalPath}: ${(err as Error).message}`);
  }
  const evalFile = decodeEvalFile(evalText);

  let md: string;
  try {
    md = readFileSync(join(skillDir, 'SKILL.md'), 'utf8');
  } catch (err) {
    throw new Error(`找不到 SKILL.md: ${(err as Error).message}`);
  }

  let fm: Manifest | null = null;
  let fmErr: Error | null = null;
  try {
    fm = parseManifest(md);
  } catch (err) {
    fmErr = err as Error;
  }
  const fmName = fm?.name ?? '';
  const skillName = fmName || evalFile.skill_name || basename(skillDir);

  const errors: string[] = [];
  const report: EvalReport = {
    skill_name: skillName,
    version: '',
    total_cases: 0,
    passed_cases: 0,
    dependency_checks: null,
    cases: null,
    passed: false,
  };
  if (fmErr || !fm) {
    errors.push(fmErr?.message ?? 'SKILL.md 解析失败');
  } else {
    report.version = fm.version;
    errors.push(...validateManifest(fm));
  }
  if (evalFile.skill_name.trim() === '') {
    errors.push('evals.json 缺少 skill_name');
  } else if (fmName !== '' && evalFile.skill_name !== fmName) {
    errors.push(`skill_name ${goQuote(evalFile.skill_name)} 与 SKILL.md name ${goQuote(fmName)} 不一致`);
  }

  // 1. 依赖项检查
  if (fm) {
    const deps = checkManifestDependencies(fm);
    report.dependency_checks = deps.length ? deps : null;
  }
  for (const dep of report.dependency_checks ?? []) {
    if (!dep.passed) errors.push(`依赖检查失败 [${dep.kind}]: ${dep.message}`);
  }

  // 2. 评测用例检查与触发词静态匹配
  const keywords = extractKeywords(fm?.description ?? '', fm?.triggers ?? []);
  if (keywords.length === 0) errors.push('SKILL.md description/trigger 未提供可用于静态 eval 的触发词');

  const seen = new Set<string>();
  const cases: CaseResult[] = [];
  for (const c of evalFile.cases) {
    if (c.id.trim() === '') {
      errors.push('存在缺少 ID 的评测用例');
      continue;
    }
    if (c.should_trigger === null) {
      errors.push(`用例 ${c.id} 缺少必填字段 should_trigger`);
      continue;
    }
    if (seen.has(c.id)) errors.push(`发现重复的用例 ID: ${c.id}`);
    seen.add(c.id);
    if (c.prompt.trim() === '') errors.push(`用例 ${c.id} 缺少 prompt`);

    const matched = matchKeywords(c.prompt, keywords);
    let passed = true;
    let message = '触发符合预期';
    if (c.should_trigger && !matched) {
      passed = false;
      message = `正向用例未命中 description 中的任何核心触发词（提取关键词: ${goList(keywords)}）`;
    } else if (!c.should_trigger && matched) {
      passed = false;
      message = `反向用例意外命中关键词 ${goList(keywords)}，可能存在过度泛化或误拦截风险`;
    }
    if (passed) report.passed_cases += 1;
    cases.push({ id: c.id, prompt: c.prompt, should_trigger: c.should_trigger, trigger_match: matched, passed, message });
  }
  report.cases = cases.length ? cases : null;

  report.total_cases = evalFile.cases.length;
  if (report.total_cases === 0) errors.push('评测集中没有定义任何用例 (cases 为空)');

  report.passed = errors.length === 0 && report.total_cases > 0 && report.passed_cases === report.total_cases;
  if (errors.length) report.errors = errors;
  // 固定字段顺序，与 Go struct 一致（errors 在 cases 之后、passed 之前）。
  const { passed, ...rest } = report;
  return { ...rest, passed } as EvalReport;
}

function isDir(path: string): boolean | null {
  try {
    return statSync(path).isDirectory();
  } catch {
    return null;
  }
}

/**
 * 解析评测目标，对齐 CortexOS resolveSkillTarget：
 * 1. 已存在的目录（必须含 SKILL.md）或 SKILL.md 文件路径：严格解析 manifest 并校验 name；
 * 2. 否则按 name 在已扫描的 Skill 里精确查找（findByName 由调用方注入，默认走 scanSkills）。
 */
export async function resolveSkillTarget(
  target: string,
  findByName: (name: string) => Promise<string | null>,
): Promise<{ skillDir: string; skillMDPath: string; name: string }> {
  const dir = isDir(target);
  if (dir === true) {
    const md = join(target, 'SKILL.md');
    if (isDir(md) === null) throw new Error(`目录 ${target} 中未找到 SKILL.md`);
    const manifest = parseManifestFromPath(md);
    validateSkillName(manifest.name);
    return { skillDir: target, skillMDPath: md, name: manifest.name };
  }
  if (dir === false && basename(target) === 'SKILL.md') {
    const manifest = parseManifestFromPath(target);
    validateSkillName(manifest.name);
    return { skillDir: dirname(target), skillMDPath: target, name: manifest.name };
  }
  const found = await findByName(target);
  if (found) return { skillDir: dirname(found), skillMDPath: found, name: target };
  throw new Error(`未找到 Skill: ${goQuote(target)}（可提供 skill 名称或目录路径）`);
}

/** Go json.MarshalIndent 默认做 HTML 转义；对齐它，保证转发输出逐字节一致。 */
export function marshalReport(report: EvalReport): string {
  return JSON.stringify(report, null, 2)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/** 文本输出，与 `cs skill eval` 原格式一致。 */
export function renderEvalText(report: EvalReport, skillName: string): string {
  const lines: string[] = [''];
  lines.push(`🧪 Skill '${skillName}' 评测结果：${report.passed ? '✅ 全部通过' : '❌ 存在未通过项'}`);
  const pct = (report.passed_cases / report.total_cases) * 100;
  lines.push(`   版本: ${report.version} | 用例通过率: ${report.passed_cases}/${report.total_cases} (${Number.isNaN(pct) ? 'NaN' : pct.toFixed(1)}%)`);
  if (report.dependency_checks?.length) {
    lines.push('', '  📦 依赖契约检查:');
    for (const dep of report.dependency_checks) {
      lines.push(`    ${dep.passed ? '✅' : '🔴'} [${dep.kind}] ${dep.name}: ${dep.message ?? ''}`);
    }
  }
  if (report.cases?.length) {
    lines.push('', '  📋 评测用例执行:');
    for (const c of report.cases) {
      lines.push(`    ${c.passed ? '✅' : '🔴'} [${c.id}] (${c.should_trigger ? '正向期望触发' : '反向应排除'}): ${c.prompt}`);
      if (!c.passed) lines.push(`       💡 原因: ${c.message ?? ''}`);
    }
  }
  if (report.errors?.length) {
    lines.push('', '  ⚠️ 错误与阻断项:');
    for (const e of report.errors) lines.push(`    • ${e}`);
  }
  lines.push('');
  return `${lines.join('\n')}\n`;
}
