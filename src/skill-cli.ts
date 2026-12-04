/**
 * `skillhub snapshot | diff | pack` 命令入口。
 *
 * 参数与退出码对齐 CortexOS `cs skill snapshot|diff|pack`（cobra），cs 会把参数原样转发过来：
 *   snapshot <skill-name-or-path> [--out <dir>] [--json] [-l|--list]
 *   snapshot list <skill-name>
 *   diff <skill-name-or-path> [snapshot-id-or-dir] [--json]
 *   pack <skill-name-or-path> [-o|--out <file>] [-f|--overwrite] [--json]
 * 额外支持 skillhub 通用的 --root <dir>（可重复）限定按名查找的扫描根。
 * 成功退出 0；参数错误与业务失败都退出 1（与 cobra RunE 返回 error 一致）。
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { parseManifest, parseManifestFromPath, validateManifest, validateSkillName } from './contract.js';
import { compareSkillDirectories } from './diff.js';
import { packageSkill, packScopeGuard, companyTracesFile } from './pack.js';
import { DEFAULT_ALLOWED_DUPLICATES, DEFAULT_EXCLUDES, DEFAULT_ROOTS } from './roots.js';
import { scanSkills } from './scan.js';
import { createSnapshot, listSnapshots } from './snapshot.js';

interface FlagSpec { long: string; short?: string; value: boolean }

interface Parsed { positionals: string[]; flags: Map<string, string | true>; roots: string[]; help: boolean }

class UsageError extends Error {}

function parseFlags(argv: string[], specs: FlagSpec[]): Parsed {
  const out: Parsed = { positionals: [], flags: new Map(), roots: [], help: false };
  const all = [...specs, { long: 'root', value: true }];
  const byLong = new Map(all.map((s) => [s.long, s]));
  const byShort = new Map(all.filter((s) => s.short).map((s) => [s.short as string, s]));
  const take = (spec: FlagSpec, inline: string | undefined, i: number): number => {
    let value: string | true = true;
    if (spec.value) {
      if (inline !== undefined) value = inline;
      else {
        if (i + 1 >= argv.length) throw new UsageError(`flag needs an argument: --${spec.long}`);
        value = argv[i + 1];
        i += 1;
      }
    } else if (inline !== undefined) {
      if (!['true', 'false'].includes(inline)) throw new UsageError(`invalid argument "${inline}" for "--${spec.long}" flag`);
      if (inline === 'false') { out.flags.delete(spec.long); return i; }
    }
    if (spec.long === 'root') out.roots.push(String(value));
    else out.flags.set(spec.long, value);
    return i;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') { out.positionals.push(...argv.slice(i + 1)); break; }
    if (arg === '-h' || arg === '--help') { out.help = true; continue; }
    if (arg.startsWith('--')) {
      const [name, inline] = arg.slice(2).split(/=(.*)/s, 2) as [string, string | undefined];
      const spec = byLong.get(name);
      if (!spec) throw new UsageError(`unknown flag: --${name}`);
      i = take(spec, inline, i);
      continue;
    }
    if (arg.startsWith('-') && arg.length > 1) {
      // pflag 短参：-f、-o file、-ofile、-lf 组合
      for (let k = 1; k < arg.length; k += 1) {
        const spec = byShort.get(arg[k]);
        if (!spec) throw new UsageError(`unknown shorthand flag: '${arg[k]}' in ${arg}`);
        if (spec.value) {
          const rest = arg.slice(k + 1);
          i = take(spec, rest ? rest.replace(/^=/, '') : undefined, i);
          break;
        }
        take(spec, undefined, i);
      }
      continue;
    }
    out.positionals.push(arg);
  }
  return out;
}

interface ResolvedSkill { skillDir: string; skillMDPath: string; name: string }

/** 与 cs resolveSkillTarget 一致：先当路径（目录或 SKILL.md），再按 name 在扫描根里找。 */
export async function resolveSkillTarget(target: string, roots: string[] = []): Promise<ResolvedSkill> {
  if (existsSync(target)) {
    const st = statSync(target);
    if (st.isDirectory()) {
      const md = join(target, 'SKILL.md');
      if (!existsSync(md)) throw new Error(`目录 ${target} 中未找到 SKILL.md`);
      const m = parseManifestFromPath(md);
      validateSkillName(m.name);
      return { skillDir: target, skillMDPath: md, name: m.name };
    }
    if (basename(target) === 'SKILL.md') {
      const m = parseManifestFromPath(target);
      validateSkillName(m.name);
      return { skillDir: dirname(target), skillMDPath: target, name: m.name };
    }
  }
  const result = await scanSkills({
    roots: roots.length ? roots : DEFAULT_ROOTS,
    explicitSkill: target,
    excludePrefixes: DEFAULT_EXCLUDES,
    allowedDuplicates: DEFAULT_ALLOWED_DUPLICATES,
  });
  const hit = result.skills.find((s) => s.name === target);
  if (hit) return { skillDir: dirname(hit.path), skillMDPath: hit.path, name: hit.name };
  throw new Error(`未找到 Skill: ${JSON.stringify(target)}（可提供 skill 名称或目录路径）`);
}

const write = (s: string) => process.stdout.write(s);
const json = (v: unknown) => write(`${JSON.stringify(v, null, 2)}\n`);

const SNAPSHOT_USAGE = `Usage:
  skillhub snapshot <skill-name-or-path> [--out <dir>] [--json] [-l|--list]
  skillhub snapshot list <skill-name>

默认存储: <SKILLHUB_DATA_DIR>/skill-snapshots/<skill>/<version>-<timestamp>-<hash>
旧 CortexOS 快照（<CORTEXOS_ROOT>/var/skill-snapshots）只读兼容，一并列出。
`;
const DIFF_USAGE = `Usage:
  skillhub diff <skill-name-or-path> [snapshot-id-or-dir] [--json]

未给 snapshot-id 时对比该 Skill 最新快照。
`;
const PACK_USAGE = `Usage:
  skillhub pack <skill-name-or-path> [-o|--out <file>] [-f|--overwrite] [--json]

不给 -o 时写入 <skill 目录>/dist/<name>-<version>.skill；显式 -o 必须在 Skill 根目录之外。
`;

function printSnapshotList(name: string): void {
  const snapshots = listSnapshots(name);
  if (!snapshots.length) {
    write(`未找到 Skill '${name}' 的快照记录\n`);
    return;
  }
  write(`📸 Skill '${name}' 历史快照 (${snapshots.length} 个):\n`);
  for (const s of snapshots) {
    write(`  • ID: ${s.id} | 版本: ${s.version} | 时间: ${s.created_at}\n    目录: ${s.snapshot_dir}\n    指纹: ${s.hash.slice(0, 8)} (${(s.files ?? []).length} 个文件)\n`);
  }
}

async function runSnapshot(argv: string[]): Promise<void> {
  const p = parseFlags(argv, [{ long: 'out', value: true }, { long: 'json', value: false }, { long: 'list', short: 'l', value: false }]);
  if (p.help) { write(SNAPSHOT_USAGE); return; }
  if (p.positionals[0] === 'list') {
    if (p.positionals.length !== 2) throw new UsageError(`accepts 1 arg(s), received ${p.positionals.length - 1}`);
    printSnapshotList(p.positionals[1]);
    return;
  }
  if (p.positionals.length !== 1) throw new UsageError(`accepts 1 arg(s), received ${p.positionals.length}`);
  if (p.flags.has('list')) { printSnapshotList(p.positionals[0]); return; }

  const { skillDir, name } = await resolveSkillTarget(p.positionals[0], p.roots);
  let meta;
  try {
    meta = createSnapshot(skillDir, { snapshotDir: (p.flags.get('out') as string | undefined) || undefined });
  } catch (err) {
    throw new Error(`创建快照失败: ${(err as Error).message}`);
  }
  if (p.flags.has('json')) { json(meta); return; }
  write(`📸 Skill '${name}' 快照创建成功\n`);
  write(`   快照 ID:   ${meta.id}\n`);
  write(`   版本基线:  ${meta.version}\n`);
  write(`   内容指纹:  ${meta.hash}\n`);
  write(`   包含文件:  ${(meta.files ?? []).length} 个\n`);
  write(`   存储目录:  ${meta.snapshot_dir}\n`);
  write('   💡 后续修改如发生退化，可基于此快照比对 diff 或回滚。\n');
}

async function runDiff(argv: string[]): Promise<void> {
  const p = parseFlags(argv, [{ long: 'json', value: false }]);
  if (p.help) { write(DIFF_USAGE); return; }
  if (p.positionals.length < 1 || p.positionals.length > 2) {
    throw new UsageError(`accepts between 1 and 2 arg(s), received ${p.positionals.length}`);
  }
  const { skillDir, name } = await resolveSkillTarget(p.positionals[0], p.roots);
  let baselineDir = '';
  const specified = p.positionals[1];
  if (specified) {
    if (existsSync(specified) && statSync(specified).isDirectory()) baselineDir = specified;
    else {
      const hit = listSnapshots(name).find((s) => s.id === specified || s.snapshot_dir.endsWith(specified));
      if (!hit) throw new Error(`未在快照库中找到快照 ${JSON.stringify(specified)}（运行 'skillhub snapshot list ${name}' 查看可用快照）`);
      baselineDir = hit.snapshot_dir;
    }
  } else {
    const snapshots = listSnapshots(name);
    if (!snapshots.length) {
      throw new Error(`Skill ${JSON.stringify(name)} 暂无历史快照基线。\n建议在重大整改或重构前运行: skillhub snapshot ${name}`);
    }
    baselineDir = snapshots[0].snapshot_dir;
  }

  let res;
  try {
    res = compareSkillDirectories(baselineDir, skillDir);
  } catch (err) {
    throw new Error(`计算差异失败: ${(err as Error).message}`);
  }
  if (p.flags.has('json')) { json(res); return; }

  write(`🔍 Skill 差异比对：${res.skill_name}\n`);
  write(`   基线版本: ${res.baseline_version} (${baselineDir})\n`);
  write(`   当前版本: ${res.target_version} (${skillDir})\n\n`);
  const sign = res.token_delta > 0 ? '+' : '';
  const pctSign = res.token_delta_pct > 0 ? '+' : '';
  write(`📊 Token 变化：基线 ${res.baseline_tokens} → 当前 ${res.target_tokens} (Δ ${sign}${res.token_delta}, ${pctSign}${res.token_delta_pct.toFixed(1)}%)\n`);
  const added = res.added_files ?? [];
  const deleted = res.deleted_files ?? [];
  const modified = res.modified_files ?? [];
  if (added.length) write(`   \x1b[32m+ 新增文件 (${added.length}):\x1b[0m ${added.join(', ')}\n`);
  if (deleted.length) write(`   \x1b[31m- 删除文件 (${deleted.length}):\x1b[0m ${deleted.join(', ')}\n`);
  if (modified.length) write(`   \x1b[33m* 修改文件 (${modified.length}):\x1b[0m ${modified.map((m) => m.path).join(', ')}\n`);
  if (!added.length && !deleted.length && !modified.length) {
    write('\n✅ 内容与基线快照完全一致，无改动。\n');
    return;
  }
  write('\n');
  for (const m of modified) {
    write(`── ${m.path} 差异 ──\n`);
    for (const line of (m.diff_text ?? '').split('\n')) {
      if (line.startsWith('+')) write(`\x1b[32m${line}\x1b[0m\n`);
      else if (line.startsWith('-')) write(`\x1b[31m${line}\x1b[0m\n`);
      else write(`${line}\n`);
    }
    write('\n');
  }
}

async function runPack(argv: string[]): Promise<void> {
  const p = parseFlags(argv, [
    { long: 'out', short: 'o', value: true },
    { long: 'overwrite', short: 'f', value: false },
    { long: 'json', value: false },
  ]);
  if (p.help) { write(PACK_USAGE); return; }
  if (p.positionals.length !== 1) throw new UsageError(`accepts 1 arg(s), received ${p.positionals.length}`);
  const { skillDir, skillMDPath, name } = await resolveSkillTarget(p.positionals[0], p.roots);

  // 1. 发布前契约校验
  let issues: string[];
  try {
    issues = validateManifest(parseManifest(readFileSync(skillMDPath, 'utf8')));
  } catch (err) {
    issues = [(err as Error).message];
  }
  if (issues.length) {
    write(`❌ Skill '${name}' 静态校验未通过，拒绝打包:\n`);
    for (const e of issues) write(`   🔴 ${e}\n`);
    throw new Error(`打包中止：存在 ${issues.length} 个未修复阻断项`);
  }
  // 2. 归属门禁（fail-closed）：publish: never / scope: company / 公司痕迹
  const guard = packScopeGuard(skillDir, name);
  if (guard.traceScanSkipped) {
    process.stderr.write(`⚠️  未配置公司痕迹词表（${companyTracesFile()}），本次跳过公司痕迹扫描；publish/scope 门禁照常生效。\n`);
  }
  // 3. 确定性打包
  let res;
  try {
    res = packageSkill(skillDir, { outputFile: (p.flags.get('out') as string | undefined) || undefined, overwrite: p.flags.has('overwrite') });
  } catch (err) {
    throw new Error(`打包失败: ${(err as Error).message}`);
  }
  if (p.flags.has('json')) { json(res); return; }
  write(`📦 Skill '${res.skill_name}' 发布包构建完成 (v${res.version})\n`);
  write(`   输出路径: ${res.output_file}\n`);
  write(`   包含文件: ${res.file_count} 个\n`);
  write(`   包体大小: ${(res.total_bytes / 1024).toFixed(2)} KB (${res.total_bytes} bytes)\n`);
  write(`   确定指纹: ${res.sha256}\n`);
  write('   💡 归档已消除时间戳漂移并剔除私有目录，可直接用于分发或发布至 GitHub Release。\n');
}

export const SKILL_OPS = new Set(['snapshot', 'diff', 'pack']);

/** 执行 snapshot/diff/pack，返回退出码（0 成功，1 失败）。错误以 cobra 风格 `Error: ...` 写 stderr。 */
export async function runSkillOp(command: string, argv: string[]): Promise<number> {
  try {
    if (command === 'snapshot') await runSnapshot(argv);
    else if (command === 'diff') await runDiff(argv);
    else if (command === 'pack') await runPack(argv);
    else throw new UsageError(`unknown command: ${command}`);
    return 0;
  } catch (err) {
    process.stderr.write(`Error: ${(err as Error).message}\n`);
    if (err instanceof UsageError) {
      process.stderr.write(command === 'snapshot' ? SNAPSHOT_USAGE : command === 'diff' ? DIFF_USAGE : PACK_USAGE);
    }
    return 1;
  }
}
