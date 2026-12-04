/**
 * Skill 确定性发布包（.skill = zip）。
 *
 * 2026-12-04 从 CortexOS internal/skill/pack.go 与 cmd/skill_scope.go 的打包门禁迁入（webkubor/skillhub#7）。
 * 保留的安全行为：
 *   - manifest 契约校验（contract.ts validateManifest）与不安全 name 拦截
 *   - publish: never 永不打包；scope: company 永不打包；公司痕迹命中且未显式 personal 拦下
 *   - 拒绝符号链接、拒绝敏感文件/目录（.env*、secrets/、*.pem 等），只打 publish 白名单
 *   - 固定 1980-01-01 时间戳与规范化权限，相同内容同一 Node/zlib 下输出字节一致
 *   - 默认拒绝覆盖；显式 -o 不能落在 Skill 根目录内
 *
 * zip 用 Node 内置 zlib（deflateRawSync + crc32）手写，不引第三方依赖。
 */
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { posix, dirname, extname, join, relative, resolve, sep, isAbsolute } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { parse as parseYaml } from 'yaml';
import { FRONTMATTER_BLOCK, parseManifest, validateManifest, validateSkillName } from './contract.js';
import { isExcluded, legacyCortexRoot } from './snapshot.js';
import { loadCompanyTracePattern, loadScopeFile, scopeGuard, scopeIndex } from './scope.js';

export interface PackageOptions {
  outputFile?: string;
  overwrite?: boolean;
}

export interface PackageResult {
  skill_name: string;
  version: string;
  output_file: string;
  file_count: number;
  total_bytes: number;
  sha256: string;
  archive_files: string[] | null;
}

/** 1980-01-01 00:00:00 的 DOS 日期/时间与 Unix 秒，保证产物字节稳定。 */
const DOS_DATE = (0 << 9) | (1 << 5) | 1;
const DOS_TIME = 0;
const FIXED_UNIX = Date.UTC(1980, 0, 1) / 1000;

export function pathWithin(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** 敏感路径判据：任一段命中 secrets/private/credentials、.env*、私钥后缀，或 basename 含 secret/credential。 */
export function sensitivePublishPath(rel: string): boolean {
  const clean = posix.normalize(rel.split(sep).join('/'));
  for (const segment of clean.split('/')) {
    const lower = segment.toLowerCase();
    if (['secrets', 'secret', 'private', 'credentials', 'credential'].includes(lower)) return true;
    if (lower.startsWith('.env') || lower.startsWith('.secret') || lower.startsWith('.credential')) return true;
    if (['.pem', '.key', '.p12', '.pfx'].some((s) => lower.endsWith(s))) return true;
  }
  const base = posix.basename(clean).toLowerCase();
  return base.includes('credential') || base.includes('secret') ||
    ['id_rsa', 'id_ed25519', 'authorized_keys', 'known_hosts'].includes(base);
}

/** 发布白名单：根目录只收 SKILL.md/README/LICENSE/CONTRIBUTING/CHANGELOG，子目录只收 scripts/references/templates/assets/evals。 */
export function isPublishPathAllowed(rel: string): boolean {
  const clean = posix.normalize(rel.split(sep).join('/'));
  const parts = clean.split('/');
  const base = posix.basename(clean).toLowerCase();
  if (parts.length === 1) {
    return ['skill.md', 'readme.md', 'license', 'license.md', 'contributing.md', 'changelog.md'].includes(base);
  }
  return ['scripts', 'references', 'templates', 'assets', 'evals'].includes(parts[0].toLowerCase());
}

function collectFiles(root: string, dir: string, out: string[]): void {
  const names = readdirSync(dir).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const name of names) {
    const full = join(dir, name);
    const rel = relative(root, full);
    const st = lstatSync(full);
    if (st.isSymbolicLink()) throw new Error(`发布包拒绝包含符号链接以防沙箱逃逸: ${rel}`);
    if (st.isDirectory()) {
      if (isExcluded(rel, true)) continue;
      if (sensitivePublishPath(rel)) throw new Error(`发布包拒绝包含敏感目录 ${JSON.stringify(rel)}`);
      collectFiles(root, full, out);
      continue;
    }
    if (sensitivePublishPath(rel)) throw new Error(`发布包拒绝包含敏感文件 ${JSON.stringify(rel)}`);
    if (!isPublishPathAllowed(rel) || isExcluded(rel, false)) continue;
    out.push(rel);
  }
}

interface ZipEntry { name: string; data: Buffer; mode: number }

/** 最小确定性 zip 写入：Deflate、固定时间、Unix 权限、扩展时间戳（与 Go archive/zip 设置 Modified 时一致）。 */
export function buildZip(entries: ZipEntry[]): Buffer {
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const flags = /^[\x20-\x7e]*$/.test(e.name) ? 0 : 0x0800;
    const compressed = deflateRawSync(e.data);
    const crc = crc32(e.data);
    const extra = Buffer.alloc(9);
    extra.writeUInt16LE(0x5455, 0);
    extra.writeUInt16LE(5, 2);
    extra.writeUInt8(1, 4);
    extra.writeUInt32LE(FIXED_UNIX, 5);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(extra.length, 28);
    chunks.push(local, name, extra, compressed);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE((3 << 8) | 20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(flags, 8);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt16LE(DOS_TIME, 12);
    cd.writeUInt16LE(DOS_DATE, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(compressed.length, 20);
    cd.writeUInt32LE(e.data.length, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt16LE(extra.length, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(((0o100000 | e.mode) << 16) >>> 0, 38);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, name, extra);

    offset += local.length + name.length + extra.length + compressed.length;
  }
  const cdBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cdBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, cdBuf, end]);
}

/** 将 Skill 目录打包为确定性的 .skill 发布包。 */
export function packageSkill(skillDir: string, opts: PackageOptions = {}): PackageResult {
  skillDir = resolve(skillDir);
  let content: string;
  try {
    content = readFileSync(join(skillDir, 'SKILL.md'), 'utf8');
  } catch (err) {
    throw new Error(`找不到 SKILL.md: ${(err as Error).message}`);
  }
  const manifest = parseManifest(content);
  const issues = validateManifest(manifest);
  if (issues.length) throw new Error(`Skill 发布契约校验失败: ${issues.join('; ')}`);
  validateSkillName(manifest.name);
  // 库层也拦 publish: never：不依赖调用方记得先跑 packScopeGuard。
  if (manifest.publish.toLowerCase() === 'never') {
    throw new Error(`'${manifest.name}' 声明了 publish: never，永不发布`);
  }
  const { name: skillName, version } = manifest;

  const explicit = Boolean(opts.outputFile);
  const outPath = resolve(opts.outputFile || join(skillDir, 'dist', `${skillName}-${version}.skill`));
  if (explicit && pathWithin(skillDir, outPath)) {
    throw new Error('显式发布包输出路径不能位于 Skill 根目录内');
  }
  if (existsSync(outPath) && !opts.overwrite) {
    throw new Error(`目标归档包已存在且未开启覆盖: ${outPath}`);
  }

  const files: string[] = [];
  try {
    collectFiles(skillDir, skillDir, files);
  } catch (err) {
    throw new Error(`扫描 Skill 目录失败: ${(err as Error).message}`);
  }
  files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const archiveFiles: string[] = [];
  const entries: ZipEntry[] = files.map((rel) => {
    const name = posix.join(skillName, rel.split(sep).join('/'));
    archiveFiles.push(name);
    const ext = extname(rel).toLowerCase();
    return { name, data: readFileSync(join(skillDir, rel)), mode: ['.sh', '.py', '.bash'].includes(ext) ? 0o755 : 0o644 };
  });
  const zip = buildZip(entries);

  try {
    mkdirSync(dirname(outPath), { recursive: true });
  } catch (err) {
    throw new Error(`创建输出目录失败: ${(err as Error).message}`);
  }
  const tmp = join(dirname(outPath), `.tmp-pack-${process.pid}-${Date.now()}.skill`);
  try {
    writeFileSync(tmp, zip, { flag: 'wx', mode: 0o644 });
    renameSync(tmp, outPath);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new Error(`移动产物到最终目标失败: ${(err as Error).message}`);
  }

  return {
    skill_name: skillName,
    version,
    output_file: outPath,
    file_count: archiveFiles.length,
    total_bytes: zip.length,
    sha256: createHash('sha256').update(zip).digest('hex'),
    archive_files: archiveFiles.length ? archiveFiles : null,
  };
}

// ── 归属门禁：唯一实现在 scope.ts（scopeGuard），这里只做抛错包装 ──

export { companyTracesFile } from './scope.js';

export interface ScopeGuardResult {
  /** 未配置公司痕迹词表时跳过扫描，调用方应提示。 */
  traceScanSkipped: boolean;
}

/** 打包出口归属门禁：抛错即拦下。顺序：publish: never → scope 裁决（frontmatter > 登记表）→ 公司痕迹扫描。 */
export function packScopeGuard(skillDir: string, skillName: string): ScopeGuardResult {
  const blocked = scopeGuard(join(skillDir, 'SKILL.md'), skillDir, skillName, scopeIndex(loadScopeFile()));
  if (blocked) throw new Error(blocked);
  return { traceScanSkipped: loadCompanyTracePattern() === null };
}
