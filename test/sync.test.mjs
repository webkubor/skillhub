import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CLI = new URL('../dist/cli.js', import.meta.url).pathname;
const { mergeRegistry, mergeLines } = await import('../dist/sync.js');

const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };

function remote() {
  const dir = mkdtempSync(join(tmpdir(), 'skillhub-sync-remote-'));
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', dir]);
  return dir;
}

function machine(name) {
  const home = mkdtempSync(join(tmpdir(), `skillhub-sync-${name}-`));
  const cfg = join(home, '.config', 'skillhub');
  mkdirSync(cfg, { recursive: true });
  const env = { ...process.env, ...GIT_ENV, HOME: home, SKILLHUB_CONFIG_DIR: cfg, SKILLHUB_DATA_DIR: join(home, 'data'), NO_COLOR: '1' };
  const run = (args) => spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8' });
  const write = (f, v) => writeFileSync(join(cfg, f), typeof v === 'string' ? v : JSON.stringify(v, null, 2) + '\n');
  const read = (f) => readFileSync(join(cfg, f), 'utf8');
  const origins = () => JSON.parse(read('skill-origins.json')).origins;
  return { cfg, run, write, read, origins };
}

const reg = (entries) => ({ version: 1, origins: entries });

test('init pushes only the allowlist; roots stay local', () => {
  const r = remote();
  const a = machine('a');
  a.write('skill-origins.json', reg({ one: { origin: 'own' } }));
  a.write('roots.txt', '/Users/a/dev/skills\n');
  a.write('company-traces.txt', 'acme\n');
  const res = a.run(['sync', 'init', r, '--json']);
  assert.equal(res.status, 0, res.stderr + res.stdout);
  assert.equal(JSON.parse(res.stdout).pushed, true);
  const files = execFileSync('git', ['-C', r, 'ls-tree', '--name-only', 'main'], { encoding: 'utf8' }).trim().split('\n').sort();
  assert.deepEqual(files, ['.gitattributes', '.gitignore', 'company-traces.txt', 'skill-origins.json']);
});

test('second machine joins: union of entries, remote wins on the same key, local backup kept', () => {
  const r = remote();
  const a = machine('a');
  a.write('skill-origins.json', reg({ shared: { origin: 'remote-value' }, onlyA: { origin: 'a' } }));
  assert.equal(a.run(['sync', 'init', r]).status, 0);

  const b = machine('b');
  b.write('skill-origins.json', reg({ shared: { origin: 'local-value' }, onlyB: { origin: 'b' } }));
  b.write('roots.txt', '/home/b/skills\n');
  const res = b.run(['sync', 'init', r, '--json']);
  assert.equal(res.status, 0, res.stderr + res.stdout);
  const report = JSON.parse(res.stdout);
  assert.ok(report.backup && existsSync(join(report.backup, 'skill-origins.json')));
  assert.deepEqual(Object.keys(b.origins()), ['onlyA', 'onlyB', 'shared']);
  assert.equal(b.origins().shared.origin, 'remote-value');
  assert.equal(b.read('roots.txt'), '/home/b/skills\n');

  assert.equal(a.run(['sync']).status, 0);
  assert.deepEqual(Object.keys(a.origins()), ['onlyA', 'onlyB', 'shared']);
});

test('concurrent additions on two machines merge without conflict; deletions propagate', () => {
  const r = remote();
  const a = machine('a');
  a.write('skill-origins.json', reg({ base: { origin: 'x' }, gone: { origin: 'y' } }));
  a.write('explicit-skills.txt', 'alpha\n');
  assert.equal(a.run(['sync', 'init', r]).status, 0);
  const b = machine('b');
  assert.equal(b.run(['sync', 'init', r]).status, 0);
  assert.deepEqual(Object.keys(b.origins()), ['base', 'gone']);

  // 两边各追加一条（JSON 里相邻位置），A 还删了一条、加了一行 txt
  const ao = a.origins(); ao.zeta = { origin: 'a' }; delete ao.gone;
  a.write('skill-origins.json', reg(ao));
  a.write('explicit-skills.txt', 'alpha\nbeta\n');
  const bo = b.origins(); bo.zeta2 = { origin: 'b' };
  b.write('skill-origins.json', reg(bo));
  b.write('explicit-skills.txt', 'alpha\ngamma\n');

  assert.equal(a.run(['sync']).status, 0);
  const res = b.run(['sync', '--json']);
  assert.equal(res.status, 0, res.stderr + res.stdout);
  assert.deepEqual(Object.keys(b.origins()), ['base', 'zeta', 'zeta2']);
  assert.deepEqual(b.read('explicit-skills.txt').trim().split('\n').sort(), ['alpha', 'beta', 'gamma']);
  assert.equal(a.run(['sync']).status, 0);
  assert.deepEqual(Object.keys(a.origins()), ['base', 'zeta', 'zeta2']);
});

test('same entry changed differently: abort, keep local file, exit 1, remote untouched', () => {
  const r = remote();
  const a = machine('a');
  a.write('skill-origins.json', reg({ k: { origin: 'base' } }));
  assert.equal(a.run(['sync', 'init', r]).status, 0);
  const b = machine('b');
  assert.equal(b.run(['sync', 'init', r]).status, 0);
  a.write('skill-origins.json', reg({ k: { origin: 'from-a' } }));
  assert.equal(a.run(['sync']).status, 0);
  const remoteHead = execFileSync('git', ['-C', r, 'rev-parse', 'main'], { encoding: 'utf8' }).trim();
  b.write('skill-origins.json', reg({ k: { origin: 'from-b' } }));
  const res = b.run(['sync', '--json']);
  assert.equal(res.status, 1);
  const report = JSON.parse(res.stdout);
  assert.equal(report.status, 'conflict');
  assert.deepEqual(report.conflicts, ['skill-origins.json']);
  assert.equal(b.origins().k.origin, 'from-b');
  assert.equal(existsSync(join(b.cfg, '.git', 'MERGE_HEAD')), false);
  assert.equal(execFileSync('git', ['-C', r, 'rev-parse', 'main'], { encoding: 'utf8' }).trim(), remoteHead);
});

test('sync without init explains how to enable; update skips it quietly', () => {
  const m = machine('solo');
  const res = m.run(['sync']);
  assert.equal(res.status, 1);
  assert.match(res.stdout, /sync init/);
  const up = m.run(['update', '--json']);
  assert.equal(up.status, 0, up.stderr);
  assert.equal(JSON.parse(up.stdout).sync.status, 'not-configured');
});

test('update runs the config sync and reports it', () => {
  const r = remote();
  const a = machine('a');
  assert.equal(a.run(['sync', 'init', r]).status, 0);
  a.write('skill-origins.json', reg({ n: { origin: 'new' } }));
  const up = a.run(['update', '--json']);
  assert.equal(up.status, 0, up.stderr);
  const s = JSON.parse(up.stdout).sync;
  assert.equal(s.status, 'ok');
  assert.equal(s.pushed, true);
  const remoteFile = execFileSync('git', ['-C', r, 'show', 'main:skill-origins.json'], { encoding: 'utf8' });
  assert.ok(JSON.parse(remoteFile).origins.n);
});

test('merge helpers: scopes by name, lines by set', () => {
  const o = JSON.stringify({ skills: [{ name: 'a', scope: 'x' }] });
  const a = JSON.stringify({ skills: [{ name: 'a', scope: 'x' }, { name: 'b', scope: 'y' }] });
  const b = JSON.stringify({ skills: [{ name: 'a', scope: 'z' }] });
  const m = mergeRegistry(o, a, b);
  assert.deepEqual(m.conflicts, []);
  assert.deepEqual(JSON.parse(m.text).skills, [{ name: 'a', scope: 'z' }, { name: 'b', scope: 'y' }]);
  assert.equal(mergeLines('x\ny\n', 'x\ny\nlocal\n', 'y\nremote\n'), 'y\nlocal\nremote\n');
});
