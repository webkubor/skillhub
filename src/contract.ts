/**
 * Skill manifest 契约：validate、bump、eval、snapshot、pack、origin 共用的唯一判据。
 *
 * 2026-12-04 从 CortexOS internal/skill/contract.go 迁入（owner 拍板：skill 管理整体归集到 skillhub）。
 * 行为与原 Go 实现一致：缺字段、版本格式错、origin/publish 非法、依赖声明写错键名都是阻断错误。
 */
import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';

export interface Requirements {
  bins?: string[];
  anyBins?: string[];
  env?: string[];
}

export interface Manifest {
  name: string;
  description: string;
  version: string;
  license: string;
  origin: string;
  publish: string;
  triggers: string[];
  requires: Requirements;
  legacyRequires: boolean;
}

export const FRONTMATTER_BLOCK = /^---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/;
const SAFE_SKILL_NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const SEMVER_STRICT = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const MANAGED_PREFIX = 'managed:';
const OPENSOURCE_PREFIX = 'opensource:';

export interface SemVer { major: number; minor: number; patch: number; prerelease: string }

export function parseSemVer(v: string): SemVer {
  const m = String(v ?? '').trim().match(SEMVER_STRICT);
  if (!m) throw new Error(`无效的 SemVer 版本号: "${String(v ?? '').trim()}"（必须符合 MAJOR.MINOR.PATCH，如 0.1.0）`);
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), prerelease: m[4] ?? '' };
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
}

/** 依赖声明拒绝未知键：写错键名必须当场失败，否则会安静退化成「无依赖」。 */
export function decodeStrictRequirements(node: unknown): Requirements {
  if (node == null) return {};
  if (typeof node !== 'object' || Array.isArray(node)) throw new Error('依赖声明必须是映射（bins / anyBins / env）');
  const allowed = new Set(['bins', 'anyBins', 'env']);
  const out: Requirements = {};
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (!allowed.has(key)) throw new Error(`field ${key} not found in type skill.Requirements`);
    if (value == null) continue;
    if (!Array.isArray(value)) throw new Error(`${key} 必须是字符串列表`);
    (out as Record<string, string[]>)[key] = value.map((x) => String(x));
  }
  return out;
}

export function parseManifest(content: string): Manifest {
  const body = content.match(FRONTMATTER_BLOCK);
  if (!body) throw new Error('SKILL.md 缺少完整 YAML frontmatter');
  let raw: Record<string, unknown>;
  try {
    raw = (parseYaml(body[1]) ?? {}) as Record<string, unknown>;
  } catch (err) {
    throw new Error(`frontmatter YAML 解析失败: ${(err as Error).message}`);
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('frontmatter YAML 解析失败: 顶层必须是映射');
  const trig = raw.trigger;
  const manifest: Manifest = {
    name: str(raw.name),
    description: str(raw.description),
    version: str(raw.version),
    license: str(raw.license),
    origin: str(raw.origin),
    publish: str(raw.publish),
    triggers: Array.isArray(trig) ? trig.map((x) => String(x)) : [],
    requires: {},
    legacyRequires: false,
  };
  const metadata = (raw.metadata && typeof raw.metadata === 'object' ? raw.metadata : {}) as Record<string, unknown>;
  const openclaw = (metadata.openclaw && typeof metadata.openclaw === 'object' ? metadata.openclaw : {}) as Record<string, unknown>;
  const openClawSet = 'requires' in openclaw;
  const legacySet = 'requires' in metadata;
  if (openClawSet && legacySet) throw new Error('metadata.openclaw.requires 与旧版 metadata.requires 不可同时声明');
  if (openClawSet) {
    try {
      manifest.requires = decodeStrictRequirements(openclaw.requires);
    } catch (err) {
      throw new Error(`metadata.openclaw.requires 无效: ${(err as Error).message}`);
    }
  }
  if (legacySet) {
    const compat = Array.isArray(metadata.compatibility) ? metadata.compatibility.map((x) => String(x).trim()) : [];
    if (!compat.includes('legacy-requires')) {
      throw new Error('检测到旧版 metadata.requires；如需兼容，显式设置 metadata.compatibility: [legacy-requires]，否则迁移到 metadata.openclaw.requires');
    }
    try {
      manifest.requires = decodeStrictRequirements(metadata.requires);
    } catch (err) {
      throw new Error(`metadata.requires 无效: ${(err as Error).message}`);
    }
    manifest.legacyRequires = true;
  }
  return manifest;
}

export function parseManifestFromPath(path: string): Manifest {
  let content: string;
  try {
    content = readFileSync(path, 'utf8');
  } catch (err) {
    throw new Error(`读取 Skill manifest 失败: ${(err as Error).message}`);
  }
  return parseManifest(content);
}

export function validateSkillName(name: string): void {
  if (!SAFE_SKILL_NAME.test(name)) {
    throw new Error(`不安全或无效的 Skill name "${name}"（仅允许小写字母、数字与连字符，且必须以字母开头）`);
  }
}

/** publish：空/allow 允许发布，never 永不发布（pack 出口强制拦截）。 */
export function validatePublish(publish: string): void {
  const p = String(publish ?? '').trim();
  if (p === '' || p === 'allow' || p === 'never') return;
  throw new Error(`publish 无效: "${publish}"（合法值: never | allow；缺省视为 allow）`);
}

/** origin：空/private、managed:<repo>、opensource:<owner/name>。非法值阻断。 */
export function validateOrigin(origin: string): void {
  const o = String(origin ?? '').trim();
  if (o === '' || o === 'private') return;
  if (o.startsWith(MANAGED_PREFIX)) {
    const repo = o.slice(MANAGED_PREFIX.length).trim();
    if (!repo) throw new Error(`origin 的 managed: 后必须写清仓库/位置（如 managed:local），实得 "${o}"`);
    if (repo.includes('://')) throw new Error(`origin 的 managed: 后不接协议头（用仓库名或路径），实得 "${o}"`);
    if (/[ \t]/.test(repo)) throw new Error(`origin 的 managed: 段含空格，实得 "${o}"`);
    return;
  }
  if (!o.startsWith(OPENSOURCE_PREFIX)) {
    throw new Error(`origin 只接受 private、managed:<repo> 或 opensource:<owner/name>，实得 "${o}"`);
  }
  const parts = o.slice(OPENSOURCE_PREFIX.length).split('/');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error(`origin 的 opensource: 后必须是 GitHub repo 形状 <owner/name>，实得 "${o}"`);
  }
  for (const p of parts) {
    const bad = p.match(/[^A-Za-z0-9_.-]/);
    if (bad) throw new Error(`origin 的 opensource: 仓库名含非法字符 "${bad[0]}"（仅允许字母/数字/_/./-），实得 "${o}"`);
  }
}

export type OriginKind = 'private' | 'managed' | 'opensource' | 'unknown';

/** 治理口径：区分真欠账（自己维护却没 version）和第三方（跟上游走）；脏值单列。 */
export function originKind(origin: string): OriginKind {
  const o = String(origin ?? '').trim();
  if (o === '' || o === 'private') return 'private';
  if (o.startsWith(MANAGED_PREFIX)) return 'managed';
  if (o.startsWith(OPENSOURCE_PREFIX)) return 'opensource';
  return 'unknown';
}

/** 阻断级契约错误列表（validate/pack/bump 共用）。 */
export function validateManifest(m: Manifest): string[] {
  const issues: string[] = [];
  if (!m.name) issues.push('缺少必填字段: name');
  else {
    try { validateSkillName(m.name); } catch (e) { issues.push((e as Error).message); }
  }
  if (!m.description) issues.push('缺少必填字段: description');
  if (!m.version) issues.push('缺少必填字段: version');
  else {
    try { parseSemVer(m.version); } catch (e) { issues.push(`version 无效: ${(e as Error).message}`); }
  }
  try { validateOrigin(m.origin); } catch (e) { issues.push((e as Error).message); }
  try { validatePublish(m.publish); } catch (e) { issues.push((e as Error).message); }
  return issues;
}
