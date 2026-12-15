/**
 * Skill 根清单与运行时目录的唯一真源（2026-12-04 归集，webkubor/skillhub#7）。
 *
 * 此前同一件事有四份清单各写各的：旧工作区的 var/skill-roots.txt、本仓的 DEFAULT_ROOTS、
 * skill-autoupdate 脚本写死的仓库列表、独立的 skill-runtimes.json。
 * 现在只认这里：
 *
 *   ~/.config/skillhub/roots.txt              自己维护的 skill 根（一行一个路径，# 注释）
 *   ~/.config/skillhub/roots-third-party.txt  第三方 skill 根（只读、只跟上游更新、不安装分发）
 *   ~/.config/skillhub/runtimes.json          可选：覆盖内置的 Agent 运行时目录表
 *
 * 根清单是个人机器的登记，不进本公开仓；`skillhub roots import <旧工作区目录>` 一次性从旧位置导入。
 * install、update、scan 全部读这里（SKILLHUB_CONFIG_DIR 可覆盖目录，测试用）。
 */
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

interface AgentKitRuntime {
  id: string;
  name: string;
  skillsDir: string;
  profiles?: boolean;
}

function loadAgentKitRuntimes(): AgentKitRuntime[] {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    const candidate = join(dir, 'node_modules', '@webkubor', 'agent-kit', 'registry', 'runtimes.json');
    if (existsSync(candidate)) {
      const parsed = JSON.parse(readFileSync(candidate, 'utf8')) as { runtimes: AgentKitRuntime[] };
      return parsed.runtimes;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error('Cannot locate @webkubor/agent-kit/registry/runtimes.json');
}

const AGENT_KIT_RUNTIMES = loadAgentKitRuntimes();

export interface Runtime {
  name: string;
  dir: string;
  install: boolean;
  scan_links: boolean;
  profiles?: boolean;
  note?: string;
}

/** 内置运行时表（真源来自 @webkubor/agent-kit，外加通用第三方兜底区）。 */
export const BUILTIN_RUNTIMES: Runtime[] = [
  ...AGENT_KIT_RUNTIMES.map((rt) => ({
    name: rt.id,
    dir: rt.skillsDir.replace(/^~\//, ''),
    install: true,
    scan_links: true,
    ...(rt.profiles ? { profiles: true } : {}),
    note: rt.name,
  })),
  { name: 'agents', dir: '.agents/skills', install: true, scan_links: true, note: '通用第三方兜底区' },
];

/** 根清单还没导入时的兜底（沿用本仓旧 DEFAULT_ROOTS 的源码区）。 */
const FALLBACK_SOURCE_ROOTS = [
  '~/dev/agent-infra',
  '~/dev/agent-skills/writing-standard-skills/skills',
  '~/dev/agent-skills',
  '~/dev/visual/ui-craft/skills',
];

function home(): string {
  return process.env.HOME ?? homedir();
}

export function configDir(): string {
  return process.env.SKILLHUB_CONFIG_DIR ?? join(home(), '.config', 'skillhub');
}

export function expandHome(p: string): string {
  return p === '~' ? home() : p.startsWith('~/') ? join(home(), p.slice(2)) : p;
}

/** 解析行式注册表：忽略空行与 # 注释，展开 ~。不检查存在性。 */
export function parseRootLines(text: string): string[] {
  return text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => resolve(expandHome(l)));
}

function readLines(file: string): string[] | null {
  if (!existsSync(file)) return null;
  return parseRootLines(readFileSync(file, 'utf8'));
}

function isDir(p: string): boolean {
  try { return statSync(p).isDirectory(); } catch { return false; }
}

export const ROOTS_FILE = 'roots.txt';
export const THIRD_PARTY_FILE = 'roots-third-party.txt';
export const RUNTIMES_FILE = 'runtimes.json';

export interface RootsInfo {
  configDir: string;
  configured: boolean;
  source: string[];
  thirdParty: string[];
  missing: string[];
  runtimes: Runtime[];
}

export function loadRuntimes(): Runtime[] {
  const file = join(configDir(), RUNTIMES_FILE);
  if (process.env.SKILLHUB_IGNORE_RUNTIMES_FILE || !existsSync(file)) return BUILTIN_RUNTIMES;
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  const list = Array.isArray(raw) ? raw : raw.runtimes;
  if (!Array.isArray(list) || list.length === 0) throw new Error(`${file} 里没有 runtimes 列表`);
  for (const r of list) if (!r || typeof r.name !== 'string' || typeof r.dir !== 'string') throw new Error(`${file} 有条目缺 name/dir`);
  return list as Runtime[];
}

/** 自己维护的根 + 第三方根（只返回真实存在的目录；不存在的进 missing）。 */
export function loadRoots(): RootsInfo {
  const dir = configDir();
  const own = readLines(join(dir, ROOTS_FILE));
  const third = readLines(join(dir, THIRD_PARTY_FILE)) ?? [];
  const sourceAll = own ?? FALLBACK_SOURCE_ROOTS.map((r) => resolve(expandHome(r)));
  const missing = [...sourceAll, ...third].filter((r) => !isDir(r));
  return {
    configDir: dir,
    configured: own !== null,
    source: sourceAll.filter(isDir),
    thirdParty: third.filter(isDir),
    missing,
    runtimes: loadRuntimes(),
  };
}

/** 运行时目录的绝对路径（含 hermes profiles）。 */
export function runtimeDirs(runtimes: Runtime[] = loadRuntimes(), only?: string): Array<{ label: string; dir: string; create: boolean }> {
  const out: Array<{ label: string; dir: string; create: boolean }> = [];
  for (const rt of runtimes) {
    if (only && only !== rt.name) continue;
    const dir = join(home(), rt.dir);
    out.push({ label: rt.name, dir, create: rt.name === 'hermes' && existsSync(join(home(), '.hermes')) });
    if (rt.profiles) {
      const profilesDir = join(home(), '.hermes', 'profiles');
      try {
        for (const entry of require_readdir(profilesDir)) out.push({ label: `${rt.name}:${entry}`, dir: join(profilesDir, entry, 'skills'), create: true });
      } catch { /* 无 profiles */ }
    }
  }
  return out;
}

function require_readdir(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name);
}

/**
 * scan 的默认扫描顺序：自己维护 → 第三方 → 运行时目录。
 * 顺序就是同名优先级：自家遮蔽第三方，源码遮蔽安装副本。
 */
export function scanRoots(info: RootsInfo = loadRoots()): string[] {
  const rt = info.runtimes.filter((r) => r.scan_links).map((r) => join(home(), r.dir));
  return [...info.source, ...info.thirdParty, ...rt];
}

function real(p: string): string {
  try { return realpathSync(p); } catch { return p; }
}

/** 按真实路径判断一个 SKILL.md 属于自维护根、第三方根，还是只在运行时目录里（none）。 */
export function rootClassifier(info: RootsInfo = loadRoots()): (skillPath: string) => 'own' | 'third' | 'none' {
  const own = info.source.map(real);
  const third = info.thirdParty.map(real);
  // 最长前缀优先：第三方根嵌在自维护根下面时（如 <own>/vendor），按更具体的第三方算。
  const tagged = [...own.map((r) => ({ r, cls: 'own' as const })), ...third.map((r) => ({ r, cls: 'third' as const }))]
    .sort((a, b) => b.r.length - a.r.length);
  return (skillPath) => {
    const p = real(skillPath);
    const hit = tagged.find(({ r }) => p === r || p.startsWith(r + '/'));
    return hit ? hit.cls : 'none';
  };
}
