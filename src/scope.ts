/**
 * Skill 归属（scope）与公司痕迹泄漏扫描。移植自 CortexOS cmd/skill_scope.go。
 *
 * scope 词汇：company | personal；空串 = 未归类。
 * 裁决顺序：frontmatter scope: > 登记表 > ""（未归类）。frontmatter 非法值按未登记处理并给提示。
 *
 * 判错代价不对称：skill 判成 personal 会让打包出口泄漏公司 know-how，不可逆 ——
 * 所以出口门禁 fail-closed：内容命中公司痕迹且未显式 personal 的一律拦下。
 *
 * 登记表是个人机器上的归属账本，不进公开仓：
 *   默认 ~/.config/skillhub/skill-scopes.json，SKILLHUB_SCOPES_FILE 可覆盖。
 *   格式与 CortexOS var/skill-scopes.json 一致（{ skills: [{ name, scope, line?, root?, reason? }] }）。
 */
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative } from 'node:path';
import { parseFrontmatter } from './scan.js';

export const SCOPE_COMPANY = 'company';
export const SCOPE_PERSONAL = 'personal';
export const SCOPE_FILTERS = ['company', 'personal', 'unclassified'] as const;
export type ScopeFilter = typeof SCOPE_FILTERS[number];

/**
 * 公司痕迹词表：SKILLHUB_COMPANY_TRACES_FILE，缺省 ~/.config/skillhub/company-traces.txt。
 * 每行一个正则片段（大小写不敏感），# 开头为注释。词表不进本仓库：仓库公开，把公司名写进源码本身就是泄漏。
 * 没配词表时不做痕迹扫描（publish/scope 门禁照常），调用方负责提示。
 */
export function companyTracesFile(): string {
  return process.env.SKILLHUB_COMPANY_TRACES_FILE || join(process.env.HOME ?? '.', '.config', 'skillhub', 'company-traces.txt');
}

export function loadCompanyTracePattern(): RegExp | null {
  let text: string;
  try {
    text = readFileSync(companyTracesFile(), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error(`读取公司痕迹词表失败: ${(err as Error).message}`);
  }
  const parts = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  return parts.length ? new RegExp(`(${parts.join('|')})`, 'i') : null;
}

export interface ScopeEntry {
  name: string;
  scope: string;
  line?: string;
  root?: string;
  reason?: string;
  [key: string]: unknown;
}

export interface ScopeFile {
  _comment?: string;
  _rules?: string;
  skills: ScopeEntry[];
  [key: string]: unknown;
}

export function scopesFilePath(): string {
  return process.env.SKILLHUB_SCOPES_FILE
    || join(process.env.HOME ?? '.', '.config', 'skillhub', 'skill-scopes.json');
}

/** 读登记表。文件缺失不算错（归类是增量治理）。 */
export function loadScopeFile(path = scopesFilePath()): ScopeFile {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { skills: [] };
    throw new Error(`读取 skill 归属登记表失败: ${(error as Error).message}`);
  }
  let parsed: ScopeFile;
  try {
    parsed = JSON.parse(raw) as ScopeFile;
  } catch (error) {
    throw new Error(`skill 归属登记表 JSON 解析失败（${path}）: ${(error as Error).message}`);
  }
  if (!Array.isArray(parsed.skills)) parsed.skills = [];
  return parsed;
}

export function saveScopeFile(file: ScopeFile, path = scopesFilePath()): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(file, null, 2)}\n`);
  renameSync(tmp, path);
}

export function scopeIndex(file: ScopeFile): Map<string, ScopeEntry> {
  const idx = new Map<string, ScopeEntry>();
  for (const e of file.skills) {
    if (e && e.name) idx.set(e.name, e);
  }
  return idx;
}

/** 归属裁决：frontmatter scope: > 登记表 > ""。返回 [scope, note]；note 非空说明有非法值被忽略。 */
export function resolveSkillScope(fmScope: string | null | undefined, name: string, index: Map<string, ScopeEntry>): [string, string] {
  const s = String(fmScope ?? '').trim().toLowerCase();
  if (s === SCOPE_COMPANY || s === SCOPE_PERSONAL) return [s, ''];
  if (s !== '') {
    return ['', `frontmatter scope=${JSON.stringify(String(fmScope))} 不是合法值（company|personal），按未登记处理`];
  }
  const e = index.get(name);
  if (e) {
    const v = String(e.scope ?? '').trim().toLowerCase();
    if (v === SCOPE_COMPANY || v === SCOPE_PERSONAL) return [v, ''];
  }
  return ['', ''];
}

/** 按归属过滤：personal 含未归类（能出门的集合），unclassified 单列，company 是永不发布集合。 */
export function filterByScope<T extends { scope: string }>(skills: T[], scope: string): T[] {
  if (scope === '') return skills;
  if (!(SCOPE_FILTERS as readonly string[]).includes(scope)) {
    throw new Error(`--scope 只接受 company | personal | unclassified，收到 ${JSON.stringify(scope)}`);
  }
  return skills.filter((s) => {
    if (scope === SCOPE_COMPANY) return s.scope === SCOPE_COMPANY;
    if (scope === 'unclassified') return s.scope === '';
    return s.scope !== SCOPE_COMPANY;
  });
}

export interface CompanyTraceHit {
  path: string;
  line: number;
  snippet: string;
}

export const MAX_TRACE_HITS = 20;

const TEXT_EXTS = new Set([
  '.md', '.markdown', '.txt', '.yaml', '.yml', '.json', '.sh', '.bash', '.py', '.js',
  '.mjs', '.cjs', '.ts', '.go', '.toml', '.html', '.css', '.xml', '.rb', '.rs',
]);

function isTraceSkipDir(name: string): boolean {
  return name === 'node_modules' || name === 'dist' || name === 'target' || name === '__pycache__' || name.startsWith('.');
}

/** 锁文件全是 base64，随机串会撞关键词（实测随机串撞上过短词），不扫。 */
function isLockFile(name: string): boolean {
  return ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'go.sum', 'cargo.lock', 'poetry.lock', 'composer.lock', 'gemfile.lock']
    .includes(name.toLowerCase());
}

/** 扫描目录下所有非二进制文件里的公司痕迹（封顶 MAX_TRACE_HITS）。顺序与 Go filepath.WalkDir 一致（字典序）。 */
export function scanCompanyTraces(dir: string, pattern: RegExp | null = loadCompanyTracePattern()): CompanyTraceHit[] {
  const hits: CompanyTraceHit[] = [];
  if (!pattern) return hits;
  const visit = (current: string): void => {
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (hits.length >= MAX_TRACE_HITS) return;
      const p = join(current, entry.name);
      if (entry.isDirectory()) {
        if (!isTraceSkipDir(entry.name)) visit(p);
        continue;
      }
      // 不按扩展名过滤：pack 白名单收 scripts/ 下无扩展名的脚本，扫描面必须不小于打包面。
      // 二进制按「前 8KB 含 NUL」判定跳过；超过 2MB 的不扫。
      if (!entry.isFile() || isLockFile(entry.name)) continue;
      let text: string;
      try {
        const buf = readFileSync(p);
        if (buf.length > 2 * 1024 * 1024 || buf.subarray(0, 8192).includes(0)) continue;
        text = buf.toString('utf8');
      } catch {
        continue;
      }
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i += 1) {
        if (!pattern.test(lines[i])) continue;
        let snippet = lines[i].trim();
        if (snippet.length > 120) snippet = `${snippet.slice(0, 120)}…`;
        hits.push({ path: p, line: i + 1, snippet });
        if (hits.length >= MAX_TRACE_HITS) break;
      }
    }
  };
  visit(dir);
  return hits;
}

/**
 * 打包/发布出口的归属门禁（fail-closed）。返回 null 才放行；否则返回告诉 owner 怎么解除的消息。
 * 顺序：publish: never > scope 非法值 > scope=company > 公司痕迹且未显式 personal。
 */
export function scopeGuard(skillMDPath: string, skillDir: string, skillName: string, index: Map<string, ScopeEntry>): string | null {
  let fmScope = '';
  let publish = '';
  try {
    const parsed = parseFrontmatter(readFileSync(skillMDPath, 'utf8'));
    if (parsed.data) {
      fmScope = String(parsed.data.scope ?? '');
      publish = String(parsed.data.publish ?? '');
    }
  } catch { /* 读不到按缺省处理 */ }

  if (publish.trim().toLowerCase() === 'never') {
    return `打包中止：'${skillName}' 声明了 publish: never，永不发布。\n`
      + '   该 skill 内容含自有环境的机器名/内网地址/凭据引用，对外发布即泄漏。\n'
      + '   确需发布时，先清理内容，再去掉 frontmatter 的 publish: never。';
  }
  const [scope, note] = resolveSkillScope(fmScope, skillName, index);
  if (note) return `打包中止：${note}`;
  if (scope === SCOPE_COMPANY) {
    return `打包中止：'${skillName}' 登记为公司技能（scope: company），永不发布。\n`
      + `   归属有误时改 ${scopesFilePath()} 或 SKILL.md frontmatter 的 scope 字段`;
  }
  const hits = scanCompanyTraces(skillDir);
  if (hits.length > 0 && scope !== SCOPE_PERSONAL) {
    const lines = [`打包中止：'${skillName}' 内容命中 ${hits.length} 处公司痕迹，且未显式登记为 personal，按泄漏风险拦下：`];
    for (const h of hits) lines.push(`   ${relative(skillDir, h.path)}:${h.line}  ${h.snippet}`);
    lines.push(`   确属个人技能：在 SKILL.md frontmatter 加 scope: personal（或在 ${scopesFilePath()} 登记）后重打包`);
    return lines.join('\n');
  }
  return null;
}

/**
 * 从 CortexOS var/skill-scopes.json 一次性导入（只读旧文件，不删）。
 * 已在本地登记表里的 name 保留本地值（本地是迁移后的真源），只补新条目；非法 scope 跳过。
 */
export function importScopes(target: ScopeFile, legacy: ScopeFile): { added: string[]; kept: string[]; invalid: string[] } {
  const idx = scopeIndex(target);
  const added: string[] = [];
  const kept: string[] = [];
  const invalid: string[] = [];
  for (const e of legacy.skills ?? []) {
    if (!e || !e.name) continue;
    const v = String(e.scope ?? '').trim().toLowerCase();
    if (v !== SCOPE_COMPANY && v !== SCOPE_PERSONAL) {
      invalid.push(e.name);
      continue;
    }
    if (idx.has(e.name)) {
      kept.push(e.name);
      continue;
    }
    target.skills.push({ ...e });
    idx.set(e.name, e);
    added.push(e.name);
  }
  if (!target._comment && legacy._comment) target._comment = legacy._comment;
  if (!target._rules && legacy._rules) target._rules = legacy._rules;
  return { added, kept, invalid };
}
