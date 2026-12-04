// 移植自 CortexOS cmd/skill_scope_test.go：归属裁决、公司痕迹扫描、出口门禁、scope 过滤与 CLI。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { filterByScope, importScopes, resolveSkillScope, scanCompanyTraces, scopeGuard } from '../dist/scope.js';

process.env.SKILLHUB_COMPANY_TRACES_FILE = join(await mkdtemp(join(tmpdir(), 'skillhub-traces-')), 'traces.txt');
await writeFile(process.env.SKILLHUB_COMPANY_TRACES_FILE, '# test\nacme-internal\n');
const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'cli.js');
const tmp = (p = 'skillhub-scope-') => mkdtemp(join(tmpdir(), p));
const idx = (entries) => new Map(Object.entries(entries).map(([name, scope]) => [name, { name, scope }]));

async function write(dir, rel, content) {
  const p = join(dir, rel);
  await mkdir(dirname(p), { recursive: true });
  await writeFile(p, content);
  return p;
}

test('resolveSkillScope：frontmatter > 登记表 > 未归类，非法值按未登记', () => {
  const index = idx({ 'manifest-company': 'company', 'manifest-personal': 'personal', 'manifest-bad': 'team' });
  const cases = [
    ['personal', 'manifest-company', 'personal'],
    ['', 'manifest-company', 'company'],
    ['', 'manifest-personal', 'personal'],
    ['', 'nobody', ''],
    ['', 'manifest-bad', ''],
    ['public', 'manifest-company', ''],
    [' Company ', 'x', 'company'],
  ];
  for (const [fm, name, want] of cases) assert.equal(resolveSkillScope(fm, name, index)[0], want, `${fm}/${name}`);
  assert.match(resolveSkillScope('public', 'x', index)[1], /不是合法值/);
});

test('scanCompanyTraces：只扫文本，跳过隐藏目录与二进制', async () => {
  const dir = await tmp();
  await write(dir, 'SKILL.md', '---\nname: x\n---\n部署到 git.acme-internal.example\n');
  await write(dir, 'scripts/a.sh', 'curl https://ci.acme-internal.example/job/x\n');
  await write(dir, 'references/clean.md', '这里干干净净没有痕迹\n');
  await write(dir, 'notes.bin', '\x00\x01acme-internal\x02');
  await write(dir, '.git/hidden.md', 'acme-internal in git dir');
  await write(dir, 'scripts/deploy', 'curl https://ci.acme-internal.example/x\n');
  await write(dir, 'package-lock.json', '"integrity": "ACME-internal"');
  const joined = scanCompanyTraces(dir).map((h) => h.path).join(',');
  assert.ok(joined.includes('SKILL.md') && joined.includes('a.sh') && joined.includes('deploy'), joined);
  for (const no of ['clean.md', 'notes.bin', 'hidden.md', 'package-lock.json']) assert.ok(!joined.includes(no), no);
});

test('scopeGuard：company 拦、未登记含痕迹拦、显式 personal 放行、干净放行', async () => {
  const dir = await tmp();
  const md = join(dir, 'SKILL.md');
  const index = idx({ comp: 'company' });
  await writeFile(md, '---\nname: comp\n---\n# ok\n');
  assert.ok(scopeGuard(md, dir, 'comp', index));
  await writeFile(md, '---\nname: unknown\n---\n连 ci.acme-internal.example\n');
  assert.ok(scopeGuard(md, dir, 'unknown', index));
  await writeFile(md, '---\nname: unknown\nscope: personal\n---\n连 ci.acme-internal.example\n');
  assert.equal(scopeGuard(md, dir, 'unknown', index), null);
  await writeFile(md, '---\nname: unknown\n---\nnothing here\n');
  assert.equal(scopeGuard(md, dir, 'unknown', index), null);
});

test('scopeGuard：publish: never 优先于 scope=personal', async () => {
  const dir = await tmp();
  const md = join(dir, 'SKILL.md');
  const index = idx({ ops: 'personal' });
  await writeFile(md, '---\nname: ops\nscope: personal\npublish: never\n---\nssh ubuntu@10.4.0.1\n');
  assert.match(scopeGuard(md, dir, 'ops', index) ?? '', /publish: never/);
  await writeFile(md, '---\nname: ops\nscope: personal\npublish: allow\n---\nnothing\n');
  assert.equal(scopeGuard(md, dir, 'ops', index), null);
  await writeFile(md, '---\nname: ops\nscope: personal\n---\nnothing\n');
  assert.equal(scopeGuard(md, dir, 'ops', index), null);
});

test('filterByScope：personal 含未归类，非法值报错', () => {
  const skills = [{ name: 'a', scope: 'company' }, { name: 'b', scope: 'personal' }, { name: 'c', scope: '' }];
  assert.deepEqual(filterByScope(skills, 'company').map((s) => s.name), ['a']);
  assert.deepEqual(filterByScope(skills, 'personal').map((s) => s.name), ['b', 'c']);
  assert.deepEqual(filterByScope(skills, 'unclassified').map((s) => s.name), ['c']);
  assert.equal(filterByScope(skills, '').length, 3);
  assert.throws(() => filterByScope(skills, 'team'));
});

test('importScopes：本地已有保留，非法跳过', () => {
  const target = { skills: [{ name: 'a', scope: 'personal' }] };
  const r = importScopes(target, { _comment: 'c', skills: [{ name: 'a', scope: 'company' }, { name: 'b', scope: 'company', reason: 'r' }, { name: 'x', scope: 'team' }] });
  assert.deepEqual(r, { added: ['b'], kept: ['a'], invalid: ['x'] });
  assert.equal(target.skills.find((e) => e.name === 'a').scope, 'personal');
  assert.equal(target._comment, 'c');
});

test('CLI：scope import/set/list/check，scan 叠加登记表', async () => {
  const home = await tmp('skillhub-home-');
  const env = {
    ...process.env, HOME: home,
    SKILLHUB_ORIGINS_FILE: join(home, 'cfg', 'skill-origins.json'),
    SKILLHUB_SCOPES_FILE: join(home, 'cfg', 'skill-scopes.json'),
    SKILLHUB_EXPLICIT_SKILLS_FILE: join(home, 'cfg', 'explicit.txt'),
    SKILLHUB_DATA_DIR: join(home, 'state'),
  };
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8' });
  const root = join(home, 'skills');
  await write(root, 'comp/SKILL.md', '---\nname: comp\n---\nbody\n');
  await write(root, 'leaky/SKILL.md', '---\nname: leaky\n---\n连 git.acme-internal.example\n');
  await write(root, 'clean/SKILL.md', '---\nname: clean\nscope: public\n---\nbody\n');

  const legacy = await write(home, 'legacy-scopes.json', JSON.stringify({ skills: [{ name: 'comp', scope: 'company' }] }));
  const legacyRaw = await readFile(legacy, 'utf8');
  assert.equal(run('scope', 'import', legacy).status, 0);
  assert.equal(await readFile(legacy, 'utf8'), legacyRaw);

  const scan = JSON.parse(run('scan', '--json', '--root', root).stdout);
  const byName = Object.fromEntries(scan.skills.map((s) => [s.name, s.scope]));
  assert.deepEqual(byName, { clean: '', comp: 'company', leaky: '' });

  const company = JSON.parse(run('scope', 'list', '--scope', 'company', '--json', '--root', root).stdout);
  assert.deepEqual(company.skills.map((s) => s.name), ['comp']);
  assert.equal(run('scope', 'list', '--scope', 'team', '--root', root).status, 1);

  assert.equal(run('scope', 'check', 'comp', '--root', root).status, 1);
  assert.equal(run('scope', 'check', 'leaky', '--root', root).status, 1);
  assert.equal(run('scope', 'set', 'leaky', 'personal', '--note', '个人笔记').status, 0);
  assert.equal(run('scope', 'check', 'leaky', '--root', root).status, 0);
  assert.equal(run('scope', 'set', 'leaky', 'team').status, 1);
  const saved = JSON.parse(await readFile(env.SKILLHUB_SCOPES_FILE, 'utf8'));
  assert.equal(saved.skills.find((e) => e.name === 'leaky').reason, '个人笔记');
});
