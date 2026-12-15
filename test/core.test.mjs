import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CLI = new URL('../dist/cli.js', import.meta.url).pathname;

function sandbox() {
  const home = mkdtempSync(join(tmpdir(), 'skillhub-core-'));
  const cfg = join(home, '.config', 'skillhub');
  const data = join(home, '.local', 'state', 'skillhub');
  mkdirSync(cfg, { recursive: true });
  const env = { ...process.env, HOME: home, SKILLHUB_CONFIG_DIR: cfg, SKILLHUB_DATA_DIR: data, NO_COLOR: '1' };
  const run = (args, opts = {}) => spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8', ...opts });
  return { home, cfg, data, env, run };
}

function skill(dir, name, version = '1.0.0', extra = '') {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name} 的描述 关键词${name}\nversion: ${version}\n${extra}---\n\n# ${name}\n`);
}

function gitRepo(dir) {
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  execFileSync('git', ['-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '-A']);
  execFileSync('git', ['-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init']);
}

test('roots/list/show/search read the single root registry', () => {
  const s = sandbox();
  const repo = join(s.home, 'dev', 'pack');
  skill(join(repo, 'skills', 'alpha'), 'alpha');
  skill(join(repo, 'skills', 'beta'), 'beta', '0.2.0');
  writeFileSync(join(s.cfg, 'roots.txt'), `# own\n${join(repo, 'skills')}\n~/dev/missing\n`);

  const roots = JSON.parse(s.run(['roots', '--json']).stdout);
  assert.equal(roots.configured, true);
  assert.deepEqual(roots.source, [join(repo, 'skills')]);
  assert.deepEqual(roots.missing, [join(s.home, 'dev', 'missing')]);

  const list = JSON.parse(s.run(['list', '--json']).stdout);
  assert.deepEqual(list.skills.map((x) => x.name).sort(), ['alpha', 'beta']);
  assert.equal(s.run(['list', '--plain']).stdout.trim().split('\n').sort().join(','), 'alpha,beta');

  const show = s.run(['show', 'alpha']);
  assert.equal(show.status, 0);
  assert.match(show.stdout, /# alpha/);
  assert.equal(s.run(['show', 'alpha', '--path']).stdout.trim(), join(repo, 'skills', 'alpha', 'SKILL.md'));
  assert.equal(s.run(['show', 'nope']).status, 1);
  const reads = JSON.parse(s.run(['reads', '--skill', 'alpha', '--json']).stdout);
  assert.equal(reads.length >= 1, true);

  assert.equal(s.run(['search', 'beta', '--plain']).stdout.trim(), 'beta');
});

test('roots import copies legacy workspace registries and prepends its skills dir', () => {
  const s = sandbox();
  const cs = join(s.home, 'cortex');
  mkdirSync(join(cs, 'var'), { recursive: true });
  writeFileSync(join(cs, 'var', 'skill-roots.txt'), '~/dev/a\n');
  writeFileSync(join(cs, 'var', 'skill-roots-third-party.txt'), '~/dev/vendor\n');
  assert.equal(s.run(['roots', 'import', cs]).status, 0);
  const own = readFileSync(join(s.cfg, 'roots.txt'), 'utf8');
  assert.match(own, new RegExp(`^${join(cs, 'skills')}$`, 'm'));
  assert.match(own, /^~\/dev\/a$/m);
  assert.equal(readFileSync(join(s.cfg, 'roots-third-party.txt'), 'utf8'), '~/dev/vendor\n');
});

test('install symlinks own skills, expands collections, skips third-party, never overwrites foreign installs', () => {
  const s = sandbox();
  const repo = join(s.home, 'dev', 'writing-pack');
  skill(join(repo, 'skills', 'alpha'), 'alpha');
  skill(join(repo, 'skills', 'beta'), 'beta');
  const vendor = join(s.home, 'vendor');
  skill(join(vendor, 'gamma'), 'gamma');
  writeFileSync(join(s.cfg, 'roots.txt'), join(repo, 'skills') + '\n');
  writeFileSync(join(s.cfg, 'roots-third-party.txt'), vendor + '\n');
  mkdirSync(join(s.home, '.claude', 'skills'), { recursive: true });

  const r = s.run(['install', 'writing-pack', '--target', 'claude']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readlinkSync(join(s.home, '.claude', 'skills', 'alpha')), join(repo, 'skills', 'alpha'));
  assert.equal(lstatSync(join(s.home, '.claude', 'skills', 'beta')).isSymbolicLink(), true);
  assert.equal(s.run(['install', 'gamma', '--target', 'claude']).status, 1, 'third-party must not be installable');
  assert.equal(s.run(['install', '--check', '--target', 'claude']).status, 0);

  // 他人同名安装保留，返回失败
  skill(join(s.home, '.codex', 'skills', 'alpha'), 'alpha');
  const clash = s.run(['install', 'alpha', '--target', 'codex']);
  assert.equal(clash.status, 1);
  assert.equal(lstatSync(join(s.home, '.codex', 'skills', 'alpha')).isSymbolicLink(), false);

  const un = s.run(['install', 'alpha', '--target', 'claude', '--uninstall']);
  assert.equal(un.status, 0, `uninstall stdout=${un.stdout} stderr=${un.stderr}`);
  assert.equal(existsSync(join(s.home, '.claude', 'skills', 'alpha')), false);
});

test('progress and update group roots by git repo and only fast-forward', () => {
  const s = sandbox();
  const upstream = join(s.home, 'up', 'solo');
  skill(upstream, 'solo', '1.1.0');
  gitRepo(upstream);
  execFileSync('git', ['-C', upstream, 'tag', 'v1.0.0']);
  const clone = join(s.home, 'dev', 'solo');
  execFileSync('git', ['clone', '-q', upstream, clone]);
  writeFileSync(join(s.cfg, 'roots.txt'), clone + '\n');

  const p = JSON.parse(s.run(['progress', '--json']).stdout);
  assert.equal(p.repos.length, 1);
  assert.equal(p.repos[0].name, 'solo');
  assert.equal(p.repos[0].tag, 'v1.0.0');
  assert.equal(p.repos[0].tagMismatch, true);
  assert.equal(p.repos[0].behind, 0);

  writeFileSync(join(upstream, 'NOTE.md'), 'x\n');
  execFileSync('git', ['-C', upstream, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qam', 'x', '--allow-empty']);
  execFileSync('git', ['-C', upstream, 'add', 'NOTE.md']);
  execFileSync('git', ['-C', upstream, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'note']);
  const dry = JSON.parse(s.run(['update', '--dry-run', '--json']).stdout);
  assert.equal(dry.updated.length, 1);
  assert.equal(existsSync(join(clone, 'NOTE.md')), false);
  const real = JSON.parse(s.run(['update', '--json']).stdout);
  assert.equal(real.updated.length, 1);
  assert.equal(existsSync(join(clone, 'NOTE.md')), true);
  assert.equal(JSON.parse(readFileSync(join(s.data, 'autoupdate-last.json'), 'utf8')).updated.length, 1);
});

test('init scaffolds a valid skill', () => {
  const s = sandbox();
  const r = s.run(['init', 'my-skill', '--category', 'dev'], { cwd: s.home });
  assert.equal(r.status, 0, r.stderr);
  assert.match(readFileSync(join(s.home, 'my-skill', 'SKILL.md'), 'utf8'), /^name: my-skill$/m);
  assert.equal(s.run(['init', 'Bad_Name'], { cwd: s.home }).status, 1);
});

test('review fixes: copy refresh, foreign broken link kept, bulk install needs roots, bad runtimes.json', () => {
  const s = sandbox();
  const repo = join(s.home, 'dev', 'pack');
  skill(join(repo, 'skills', 'alpha'), 'alpha');
  mkdirSync(join(s.home, '.claude', 'skills'), { recursive: true });

  // 没有 roots.txt：批量安装被拒，指名安装照常（兜底根里找不到就报缺失）
  assert.equal(s.run(['install', '--target', 'claude']).status, 1);

  writeFileSync(join(s.cfg, 'roots.txt'), join(repo, 'skills') + '\n');
  assert.equal(s.run(['install', 'alpha', '--target', 'claude', '--copy']).status, 0);
  writeFileSync(join(repo, 'skills', 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: v2\nversion: 2.0.0\n---\n# v2\n');
  assert.equal(s.run(['install', 'alpha', '--target', 'claude', '--copy']).status, 0);
  assert.match(readFileSync(join(s.home, '.claude', 'skills', 'alpha', 'SKILL.md'), 'utf8'), /# v2/);

  // 别人的断链不接管
  mkdirSync(join(s.home, '.codex', 'skills'), { recursive: true });
  symlinkSync('/nonexistent/elsewhere', join(s.home, '.codex', 'skills', 'alpha'));
  assert.equal(s.run(['install', 'alpha', '--target', 'codex']).status, 1);
  assert.equal(readlinkSync(join(s.home, '.codex', 'skills', 'alpha')), '/nonexistent/elsewhere');

  // runtimes.json 写坏：help 不崩
  writeFileSync(join(s.cfg, 'runtimes.json'), '{}');
  const help = s.run(['help']);
  assert.equal(help.status, 0);
  assert.match(help.stderr, /内置运行时表/);
  // 用法错误只打一行
  const show = s.run(['show']);
  assert.equal(show.status, 1);
  assert.doesNotMatch(show.stderr, /at .*\.js:\d+/);
});

test('debt classifier: nested third-party root wins over enclosing own root', () => {
  const s = sandbox();
  const own = join(s.home, 'src');
  skill(join(own, 'mine'), 'mine', '1.0.0');
  mkdirSync(join(own, 'vendor', 'bar'), { recursive: true });
  writeFileSync(join(own, 'vendor', 'bar', 'SKILL.md'), '---\nname: bar\ndescription: d\n---\n# bar\n');
  writeFileSync(join(s.cfg, 'roots.txt'), own + '\n');
  writeFileSync(join(s.cfg, 'roots-third-party.txt'), join(own, 'vendor') + '\n');
  const d = JSON.parse(s.run(['debt', '--json']).stdout);
  assert.deepEqual(d.debt, []);
});
