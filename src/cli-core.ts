/**
 * 根清单、目录、安装、同步、进度命令（webkubor/skillhub#7）。
 * 独立参数解析：这些命令有布尔开关（--plain/--copy/--dry-run …），cli.ts 的通用解析器会吞掉它们。
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sessionID } from './agent-read.js';
import { findSkill, initSkill, listJson, readSkillBody, renderList, renderSearch, searchSkills } from './catalog.js';
import { configDir, expandHome, loadRoots, ROOTS_FILE, runtimeDirs, THIRD_PARTY_FILE } from './config.js';
import { runInstall } from './install.js';
import { renderPrune, runPrune } from './prune.js';
import { renderProgress, repoProgress, runUpdate } from './repos.js';
import { DEFAULT_ALLOWED_DUPLICATES, DEFAULT_EXCLUDES, DEFAULT_ROOTS } from './roots.js';
import { scanSkills } from './scan.js';
import { applySkillRegistries } from './origin.js';
import { UsageStore } from './usage.js';
import { renderSync, runMergeDriver, runSync, runSyncInit } from './sync.js';

export const CORE_HELP = `
Catalog & lifecycle:
  skillhub roots [--json]                               # 唯一根清单：自维护 / 第三方 / 运行时目录
  skillhub roots import <旧工作区目录>                  # 一次性把 var/skill-roots*.txt 导入 ~/.config/skillhub
  skillhub runtimes [--json]                            # Agent 运行时 skill 目录
  skillhub list [--json] [--plain] [--broken] [--scope company|personal]
  skillhub show <name> [--path]                         # 看全文（记一次读取）
  skillhub search <keyword> [--plain]
  skillhub init <name> [--author <a>] [--category <c>]  # 在当前目录从模板建 skill
  skillhub install [name|集合名 ...] [--target <rt>] [--copy] [--list] [--check] [--uninstall]
  skillhub prune [--apply] [--json] [--unused-days <N>] [--archive-unused] [--target <rt>]
                                                        # 清理失效根、断链、同源重复软链与已归档残留（默认预览）
  skillhub update [--dry-run] [--no-sync] [--json]      # 所有 skill 仓只快进同步上游，并顺带做配置同步
  skillhub sync [--dry-run] [--json]                    # 个人配置（origins/scopes/traces/explicit）跨机同步
  skillhub sync init <私有远端 git 地址>                 # 把 ~/.config/skillhub 接到私有同步仓（roots*.txt 不同步）
  skillhub progress [--json] [--fetch]                  # 每个 skill 仓的版本 / tag / 同步 / 欠账
`;

interface CoreArgs { positionals: string[]; bools: Set<string>; values: Record<string, string>; roots: string[] }

const VALUE_FLAGS = new Set(['--target', '--author', '--category', '--scope', '--agent', '--session', '--root', '--unused-days']);

function parse(argv: string[]): CoreArgs {
  const a: CoreArgs = { positionals: [], bools: new Set(), values: {}, roots: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--root') a.roots.push(argv[++i] ?? '');
    else if (VALUE_FLAGS.has(arg)) a.values[arg.slice(2)] = argv[++i] ?? '';
    else if (arg.startsWith('--') && arg.includes('=')) { const [k, v] = arg.slice(2).split(/=(.*)/s); a.values[k] = v; }
    else if (arg.startsWith('--')) a.bools.add(arg.slice(2));
    else a.positionals.push(arg);
  }
  return a;
}

const out = (s: string) => process.stdout.write(s);
const color = () => process.stdout.isTTY === true && !process.env.NO_COLOR;

async function scan(roots: string[] = []) {
  return applySkillRegistries(await scanSkills({ roots: roots.length ? roots : DEFAULT_ROOTS, excludePrefixes: DEFAULT_EXCLUDES, allowedDuplicates: DEFAULT_ALLOWED_DUPLICATES }));
}

function rootsImport(sourceDir: string): string[] {
  const src = resolve(expandHome(sourceDir));
  const own = join(src, 'var', 'skill-roots.txt');
  if (!existsSync(own)) throw new Error(`找不到 ${own}`);
  const dir = configDir();
  mkdirSync(dir, { recursive: true });
  const written: string[] = [];
  const target = join(dir, ROOTS_FILE);
  if (existsSync(target)) copyFileSync(target, `${target}.bak`);
  const header = `# skillhub 唯一根清单：自己维护的 skill 根（2026-12-04 自 ${own} 导入）\n# 源工作区自带的 skills 目录排在最前。\n${join(src, 'skills')}\n\n`;
  writeFileSync(target, header + readFileSync(own, 'utf8'));
  written.push(target);
  const third = join(src, 'var', 'skill-roots-third-party.txt');
  if (existsSync(third)) {
    const t = join(dir, THIRD_PARTY_FILE);
    if (existsSync(t)) copyFileSync(t, `${t}.bak`);
    copyFileSync(third, t);
    written.push(t);
  }
  return written;
}

/** 处理了返回 true；不是本模块的命令返回 false。用法/业务错误只打一行 Error 并退出 1，不吐堆栈。 */
export async function runCore(command: string, argv: string[]): Promise<boolean> {
  try {
    return await dispatch(command, argv);
  } catch (e) {
    process.stderr.write(`Error: ${(e as Error).message}\n`);
    process.exitCode = 1;
    return true;
  }
}

async function dispatch(command: string, argv: string[]): Promise<boolean> {
  const a = parse(argv);
  const json = a.bools.has('json');
  switch (command) {
    case 'roots': {
      if (a.positionals[0] === 'import') {
        if (!a.positionals[1]) throw new Error('usage: skillhub roots import <旧工作区目录>');
        for (const f of rootsImport(a.positionals[1])) out(`written: ${f}\n`);
        return true;
      }
      const info = loadRoots();
      if (json) { out(JSON.stringify(info, null, 2) + '\n'); return true; }
      out(`config: ${info.configDir}${info.configured ? '' : '（未导入，使用内置兜底；运行 skillhub roots import <旧工作区目录>）'}\n`);
      out(`\n自维护 (${info.source.length}):\n${info.source.map((r) => `  ${r}`).join('\n')}\n`);
      out(`\n第三方 (${info.thirdParty.length}):\n${info.thirdParty.map((r) => `  ${r}`).join('\n') || '  —'}\n`);
      if (info.missing.length) out(`\n登记了但目录不存在 (${info.missing.length}):\n${info.missing.map((r) => `  ${r}`).join('\n')}\n`);
      return true;
    }
    case 'runtimes': {
      const dirs = runtimeDirs();
      // runtimes = 运行时表（供外部巡检脚本读取），dirs = 展开后的绝对目录（含 hermes profiles）
      if (json) { out(JSON.stringify({ runtimes: loadRoots().runtimes, dirs: dirs.map((d) => ({ ...d, exists: existsSync(d.dir) })) }, null, 2) + '\n'); return true; }
      for (const d of dirs) out(`  ${d.label.padEnd(20)} ${existsSync(d.dir) ? '✓' : '·'} ${d.dir}\n`);
      return true;
    }
    case 'list': {
      const result = await scan(a.roots);
      if (a.bools.has('broken')) {
        if (json) out(JSON.stringify(result.broken, null, 2) + '\n');
        else out(result.broken.length ? result.broken.map((b) => `  ${b.path}\n    ${b.reason}`).join('\n') + '\n' : '没有格式坏掉的 SKILL.md\n');
        return true;
      }
      out(json ? listJson(result) + '\n' : renderList(result, { color: color(), plain: a.bools.has('plain'), scope: a.values.scope }));
      return true;
    }
    case 'show': {
      const name = a.positionals[0];
      if (!name) throw new Error('usage: skillhub show <name> [--path]');
      const skill = findSkill(await scan(a.roots), name);
      if (!skill) { process.stderr.write(`未找到 skill: ${name}（skillhub search ${name} 试试）\n`); process.exitCode = 1; return true; }
      if (a.bools.has('path')) { out(skill.path + '\n'); return true; }
      out(readSkillBody(skill));
      try {
        const store = new UsageStore();
        try { store.recordRead({ skill: name, agent: a.values.agent ?? process.env.SKILLHUB_AGENT ?? '', session: a.values.session ?? sessionID(), source: 'skillhub-show' }); } finally { store.close(); }
      } catch { /* 记录失败不影响读取 */ }
      return true;
    }
    case 'search': {
      const kw = a.positionals.join(' ');
      if (!kw) throw new Error('usage: skillhub search <keyword>');
      const hits = searchSkills(await scan(a.roots), kw);
      out(json ? JSON.stringify(hits, null, 2) + '\n' : renderSearch(hits, kw, { color: color(), plain: a.bools.has('plain') }));
      return true;
    }
    case 'init': {
      const name = a.positionals[0];
      if (!name) throw new Error('usage: skillhub init <name>');
      const files = initSkill(name, { cwd: process.cwd(), author: a.values.author ?? process.env.USER ?? 'unknown', category: a.values.category ?? 'uncategorized' });
      out(`✅ 已创建 ${name}\n${files.map((f) => `  ${f}`).join('\n')}\n下一步: 填写 SKILL.md，然后 skillhub validate ${name}\n`);
      return true;
    }
    case 'install': {
      if (a.bools.has('help') || argv.includes('-h')) {
        out('usage: skillhub install [name|集合名 ...] [--target <rt>] [--copy] [--list] [--check] [--uninstall]\n');
        return true;
      }
      const failures = runInstall({
        names: a.positionals,
        target: a.values.target,
        copy: a.bools.has('copy'),
        list: a.bools.has('list'),
        check: a.bools.has('check'),
        uninstall: a.bools.has('uninstall'),
      });
      if (failures) process.exitCode = 1;
      return true;
    }
    case 'prune': {
      if (a.bools.has('help') || argv.includes('-h')) {
        out('usage: skillhub prune [--apply] [--json] [--unused-days <N>] [--archive-unused] [--target <rt>]\n');
        return true;
      }
      const unusedDays = a.values['unused-days'] !== undefined ? Number(a.values['unused-days']) : 30;
      if (!Number.isFinite(unusedDays) || unusedDays < 1) {
        throw new Error('--unused-days 必须是正整数');
      }
      const report = await runPrune({
        apply: a.bools.has('apply'),
        target: a.values.target,
        unusedDays: Math.floor(unusedDays),
        archiveUnused: a.bools.has('archive-unused'),
        roots: a.roots,
      });
      out(json ? JSON.stringify(report, null, 2) + '\n' : renderPrune(report));
      return true;
    }
    case 'update': {
      const report = runUpdate({ dryRun: a.bools.has('dry-run'), noSync: a.bools.has('no-sync'), log: json ? () => {} : (s) => out(s + '\n') });
      if (json) out(JSON.stringify(report, null, 2) + '\n');
      else if (!report.updated.length && !report.skipped.length && !report.errors.length) out('所有 skill 仓已是最新\n');
      if (report.errors.length) process.exitCode = 1; // fetch/快进失败要让 launchd/CI 看得见；skipped 是留人处理，不算失败
      return true;
    }
    case 'sync': {
      const sub = a.positionals[0];
      if (sub === 'merge-driver') { process.exitCode = runMergeDriver(a.positionals.slice(1)); return true; }
      if (sub && sub !== 'init') throw new Error(`未知子命令 sync ${sub}`);
      const report = sub === 'init' ? runSyncInit(a.positionals[1] ?? '') : runSync({ dryRun: a.bools.has('dry-run') });
      out(json ? JSON.stringify(report, null, 2) + '\n' : renderSync(report));
      if (report.status !== 'ok' && report.status !== 'local-only') process.exitCode = 1; // 显式调用时未启用也算失败
      return true;
    }
    case 'progress': {
      const p = repoProgress({ fetch: a.bools.has('fetch') });
      out(json ? JSON.stringify(p, null, 2) + '\n' : renderProgress(p));
      return true;
    }
    default:
      return false;
  }
}
