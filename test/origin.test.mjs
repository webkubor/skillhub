// 移植自 CortexOS cmd/skill_origin_test.go：侧车读写、root 标识稳定、批量导入不改第三方 SKILL.md、
// 以及 `skillhub origin` 与 `cs skill origin` 的 CLI 兼容（子命令/参数/退出码）。全部走临时目录。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyPlans, importLegacyOrigins, loadOrigins, originFor, originFromLockEntry, originKey,
  originRootID, planOrigins, saveOrigins, setOrigin, lockIndex,
} from '../dist/origin.js';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'cli.js');

async function tmp(prefix = 'skillhub-origin-') {
  return mkdtemp(join(tmpdir(), prefix));
}

async function writeSkill(root, name, extra = '') {
  const dir = join(root, name);
  await mkdir(dir, { recursive: true });
  const path = join(dir, 'SKILL.md');
  await writeFile(path, `---\nname: ${name}\ndescription: demo ${name}\n${extra}---\n\nbody\n`);
  return path;
}

async function isolatedEnv() {
  const home = await tmp('skillhub-home-');
  return {
    home,
    env: {
      ...process.env,
      HOME: home,
      SKILLHUB_ORIGINS_FILE: join(home, 'cfg', 'skill-origins.json'),
      SKILLHUB_SCOPES_FILE: join(home, 'cfg', 'skill-scopes.json'),
      SKILLHUB_EXPLICIT_SKILLS_FILE: join(home, 'cfg', 'explicit.txt'),
      SKILLHUB_DATA_DIR: join(home, 'state'),
    },
  };
}

function run(env, ...args) {
  return spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8' });
}

test('侧车不存在返回空登记，写后可回读且 version=1', async () => {
  const file = join(await tmp(), 'nested', 'skill-origins.json');
  const reg = loadOrigins(file);
  assert.deepEqual(reg.origins, {});
  reg.origins[originKey('demo', '/root/a')] = { skill: 'demo', root: '/root/a', path: '/root/a/demo/SKILL.md', origin: 'opensource:foo/bar', note: '测试', updated: '2026-11-09 00:00:00' };
  saveOrigins(reg, file);
  const back = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(back.version, 1);
  assert.equal(back.origins[originKey('demo', '/root/a')].origin, 'opensource:foo/bar');
  assert.equal(loadOrigins(file).origins[originKey('demo', '/root/a')].note, '测试');
});

test('originFor：侧车优先于 frontmatter，同名不同 root 不串号', () => {
  const side = { [originKey('demo', '/root/a')]: { skill: 'demo', root: '/root/a', origin: 'opensource:foo/bar' } };
  assert.equal(originFor({ name: 'demo', path: '/root/a/demo/SKILL.md', origin: 'private' }, side), 'opensource:foo/bar');
  assert.equal(originFor({ name: 'demo', path: '/root/a/demo/SKILL.md', origin: 'private' }, {}), 'private');
  assert.equal(originFor({ name: 'demo', path: '/root/b/demo/SKILL.md' }, side), 'private');
});

test('originFor：旧登记手写 root 标识出现在路径上时命中', () => {
  const side = { 'account-custody@writing-standard-skills': { skill: 'account-custody', root: 'writing-standard-skills', origin: 'opensource:webkubor/writing-standard-skills' } };
  const path = '/Users/x/dev/agent-skills/writing-standard-skills/skills/account-custody/SKILL.md';
  assert.equal(originFor({ name: 'account-custody', path }, side), 'opensource:webkubor/writing-standard-skills');
  assert.equal(originFor({ name: 'account-custody', path: '/elsewhere/skills/account-custody/SKILL.md' }, side), 'private');
});

test('root 标识跨机稳定，键不含绝对路径', () => {
  const cases = {
    '/Users/webkubor/.dsh/skills': 'dsh-skills',
    '/Users/webkubor/.agents/skills': 'agents-skills',
    '/Users/webkubor/dev/cs/CortexOS/skills': 'CortexOS-skills',
    '/Users/other/.dsh/skills': 'dsh-skills',
    '': 'unknown-root',
  };
  for (const [root, want] of Object.entries(cases)) assert.equal(originRootID(root), want, root);
  const k1 = originKey('demo', '/Users/webkubor/.dsh/skills');
  assert.equal(k1, originKey('demo', '/Users/other/.dsh/skills'));
  assert.notEqual(k1, originKey('demo', '/Users/webkubor/.agents/skills'));
  assert.ok(!k1.includes('/Users/'));
});

test('worktree 形态 root 归一到主仓名', async () => {
  const base = await tmp();
  const wt = join(base, 'CortexOS', '.claude', 'worktrees', 'skill-debt');
  await mkdir(join(wt, 'skills'), { recursive: true });
  await writeFile(join(wt, '.git'), `gitdir: ${join(base, 'CortexOS', '.git', 'worktrees', 'skill-debt')}\n`);
  assert.equal(originRootID(join(wt, 'skills')), 'CortexOS-skills');
});

test('批量导入计划：规则 > 锁文件 > 软链 > 兜底，且不改第三方 SKILL.md', async () => {
  const root = await tmp();
  const md = await writeSkill(root, 'agency-example');
  const before = await stat(md);
  const content = await readFile(md, 'utf8');
  const plans = planOrigins([{ name: 'agency-example', path: md }]);
  assert.equal(plans[0].origin, 'opensource:msitarzewski/agency-agents');
  assert.equal(await readFile(md, 'utf8'), content);
  assert.equal((await stat(md)).mtimeMs, before.mtimeMs);

  assert.equal(planOrigins([{ name: 'image', path: '/r/image/SKILL.md' }])[0].origin, 'managed:local');
  const lock = new Map([['lark-approval', { origin: 'opensource:larksuite/lark-cli', note: 'x' }]]);
  assert.equal(planOrigins([{ name: 'lark-approval', path: '/r/lark-approval/SKILL.md' }], lock)[0].origin, 'opensource:larksuite/lark-cli');
  const fallback = planOrigins([{ name: 'mystery', path: '/r/mystery/SKILL.md' }])[0];
  assert.equal(fallback.origin, 'managed:local');
  assert.match(fallback.note, /依据不足/);

  // 软链到自有 git 仓 → managed:<仓名>
  const repo = join(await tmp(), 'my-repo');
  await mkdir(join(repo, '.git'), { recursive: true });
  const real = await writeSkill(join(repo, 'skills'), 'linked');
  const linkRoot = await tmp();
  await symlink(dirname(real), join(linkRoot, 'linked'));
  const linked = planOrigins([{ name: 'linked', path: join(linkRoot, 'linked', 'SKILL.md') }])[0];
  assert.equal(linked.origin, 'managed:my-repo');
});

test('锁文件条目映射与安装记录读取', async () => {
  const cases = [
    ['msitarzewski/agency-agents', 'github', 'https://github.com/x/y.git', 'opensource:msitarzewski/agency-agents'],
    ['open.feishu.cn', 'well-known', 'https://open.feishu.cn/lark-cli/x.tar.gz', 'opensource:larksuite/lark-cli'],
    ['', 'unknown', '', ''],
    ['https://github.com/a/b', 'github', '', ''],
  ];
  for (const [source, type, url, want] of cases) assert.equal(originFromLockEntry(source, type, url)[0], want);

  const home = await tmp();
  await mkdir(join(home, '.agents', 'skills'), { recursive: true });
  await writeFile(join(home, '.agents', '.skill-lock.json'), JSON.stringify({ skills: { 'a-skill': { source: 'o/r', sourceType: 'github', sourceUrl: 'u' } } }));
  await writeFile(join(home, '.agents', 'skills', '.ai-skills-install.json'), JSON.stringify({ package: '@acme/skills', skills: { 'b-skill': { version: '1.2.0' } } }));
  const idx = lockIndex(home);
  assert.equal(idx.get('a-skill').origin, 'opensource:o/r');
  assert.equal(idx.get('b-skill').origin, 'managed:@acme/skills');
});

test('setOrigin 拒绝非法 origin；applyPlans 写入 root 标识', () => {
  const reg = { version: 1, origins: {} };
  assert.throws(() => setOrigin(reg, { name: 'x', path: '/r/x/SKILL.md' }, 'company'));
  setOrigin(reg, { name: 'x', path: '/Users/a/.dsh/skills/x/SKILL.md' }, 'managed:local', 'T');
  assert.deepEqual(reg.origins['x@dsh-skills'], { skill: 'x', root: 'dsh-skills', path: '', origin: 'managed:local', updated: 'T' });
  applyPlans(reg, [{ skill: 'y', root: '/Users/a/.agents/skills', origin: 'opensource:a/b', note: 'n' }], 'T');
  assert.equal(reg.origins['y@agents-skills'].origin, 'opensource:a/b');
});

test('旧登记导入：保留附加字段，本地已有不覆盖，非法跳过', () => {
  const target = { version: 1, origins: { 'k@r': { skill: 'k', root: 'r', path: '', origin: 'managed:local', updated: 'local' } } };
  const legacy = { version: 1, origins: {
    'k@r': { skill: 'k', root: 'r', origin: 'opensource:a/b', updated: 'old' },
    'n@r': { skill: 'n', root: 'r', origin: 'opensource:a/b', source: 'github.com/a/b', updated: 'old' },
    'bad@r': { skill: 'bad', root: 'r', origin: 'bogus:x', updated: 'old' },
  } };
  const r = importLegacyOrigins(target, legacy);
  assert.deepEqual(r, { added: ['n@r'], kept: ['k@r'], invalid: ['bad@r'] });
  assert.equal(target.origins['k@r'].origin, 'managed:local');
  assert.equal(target.origins['n@r'].source, 'github.com/a/b');
  assert.equal(target.origins['n@r'].path, '');
});

test('CLI：origin set/list/import 与 cs skill origin 参数和退出码兼容', async () => {
  const { home, env } = await isolatedEnv();
  const root = join(home, 'skills');
  await writeSkill(root, 'demo');
  await writeSkill(root, 'agency-x');

  // 参数个数不对 / origin 非法 / 找不到 skill → 退出码 1
  assert.equal(run(env, 'origin', 'set', 'demo', '--root', root).status, 1);
  assert.equal(run(env, 'origin', 'set', 'demo', 'company', '--root', root).status, 1);
  assert.equal(run(env, 'origin', 'set', 'nope', 'managed:local', '--root', root).status, 1);
  assert.equal(run(env, 'origin', 'bogus').status, 1);

  const set = run(env, 'origin', 'set', 'demo', 'opensource:foo/bar', '--root', root);
  assert.equal(set.status, 0, set.stderr);
  assert.match(set.stdout, /已标记 demo → opensource:foo\/bar/);

  const list = run(env, 'origin', 'list', '--json');
  assert.equal(list.status, 0);
  const payload = JSON.parse(list.stdout);
  assert.equal(payload.count, 1);
  assert.equal(payload.file, env.SKILLHUB_ORIGINS_FILE);
  assert.deepEqual(Object.keys(payload.entries[0]).sort(), ['origin', 'path', 'root', 'skill', 'updated']);
  assert.equal(payload.entries[0].root, originRootID(root));
  assert.ok(payload.entries[0].root.endsWith('-skills'));

  // scan 叠加侧车：origin 来自侧车
  const scan = JSON.parse(run(env, 'scan', '--json', '--root', root).stdout);
  assert.equal(scan.skills.find((s) => s.name === 'demo').origin, 'opensource:foo/bar');

  const dry = run(env, 'origin', 'import', '--dry-run', '--root', root);
  assert.equal(dry.status, 0);
  assert.match(dry.stdout, /（dry-run）将登记 2 个 skill，不写盘/);
  assert.equal(JSON.parse(run(env, 'origin', 'list', '--json').stdout).count, 1, 'dry-run 不写盘');

  const imp = run(env, 'origin', 'import', '--root', root);
  assert.equal(imp.status, 0, imp.stderr);
  assert.match(imp.stdout, /已登记 2 个 skill 的 origin/);
  const after = JSON.parse(run(env, 'origin', 'list', '--json').stdout);
  assert.equal(after.entries.find((e) => e.skill === 'agency-x').origin, 'opensource:msitarzewski/agency-agents');
});

test('CLI：origin import <legacy-file> 只读旧文件', async () => {
  const { home, env } = await isolatedEnv();
  const legacyPath = join(home, 'legacy.json');
  const legacyRaw = JSON.stringify({ version: 1, origins: { 'a@r': { skill: 'a', root: 'r', path: '', origin: 'managed:CortexOS', updated: 'x' } } });
  await writeFile(legacyPath, legacyRaw);

  const dry = run(env, 'origin', 'import', legacyPath, '--dry-run');
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(JSON.parse(run(env, 'origin', 'list', '--json').stdout).count, 0);

  const imp = run(env, 'origin', 'import', legacyPath);
  assert.equal(imp.status, 0, imp.stderr);
  assert.match(imp.stdout, /新增 1/);
  assert.equal(JSON.parse(run(env, 'origin', 'list', '--json').stdout).entries[0].origin, 'managed:CortexOS');
  assert.equal(await readFile(legacyPath, 'utf8'), legacyRaw, '旧文件不被改动');
  assert.equal(run(env, 'origin', 'import', join(home, 'missing.json')).status, 1);
});
