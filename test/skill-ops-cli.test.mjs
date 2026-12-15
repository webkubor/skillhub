import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const cli = new URL('../dist/cli.js', import.meta.url).pathname;

function setup() {
  const t = mkdtempSync(join(tmpdir(), 'skillhub-ops-cli-'));
  const env = { ...process.env, SKILLHUB_DATA_DIR: join(t, 'data'), SKILLHUB_LEGACY_ROOT: join(t, 'no-legacy'), SKILLHUB_COMPANY_TRACES_FILE: join(t, 'none.txt'), SKILLHUB_SCOPES_FILE: join(t, 'none.json') };
  const root = join(t, 'skills');
  const dir = join(root, 'cli-skill');
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), '---\nname: cli-skill\nversion: 0.3.0\ndescription: cli test\n---\n\n# CLI\n');
  writeFileSync(join(dir, 'scripts', 'a.sh'), 'echo a\n');
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { env, encoding: 'utf8' });
  return { t, env, root, dir, run };
}

test('snapshot → diff → list via CLI by name with --root', () => {
  const { root, dir, run } = setup();
  const snap = run('snapshot', 'cli-skill', '--root', root, '--json');
  assert.equal(snap.status, 0, snap.stderr);
  const meta = JSON.parse(snap.stdout);
  assert.equal(meta.version, '0.3.0');

  const same = run('diff', dir);
  assert.equal(same.status, 0, same.stderr);
  assert.match(same.stdout, /完全一致/);

  appendFileSync(join(dir, 'SKILL.md'), '\nNew line here.\n');
  const diff = run('diff', dir, meta.id, '--json');
  assert.equal(diff.status, 0, diff.stderr);
  const res = JSON.parse(diff.stdout);
  assert.deepEqual(res.modified_files.map((m) => m.path), ['SKILL.md']);
  assert.ok(res.token_delta > 0);

  const list = run('snapshot', 'list', 'cli-skill');
  assert.equal(list.status, 0);
  assert.match(list.stdout, /历史快照 \(1 个\)/);
  assert.equal(run('snapshot', 'cli-skill', '-l').stdout, list.stdout);
});

test('diff without any snapshot exits 1', () => {
  const { dir, run } = setup();
  const r = run('diff', dir);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^Error: .*暂无历史快照基线/m);
});

test('pack flags -o/-f/--json and exit codes', () => {
  const { t, dir, run } = setup();
  const out = join(t, 'out', 'cli.skill');
  const a = run('pack', dir, '-o', out, '--json');
  assert.equal(a.status, 0, a.stderr);
  assert.match(a.stderr, /未配置公司痕迹词表/);
  const first = JSON.parse(a.stdout);
  assert.equal(first.file_count, 2);

  const again = run('pack', dir, `--out=${out}`);
  assert.equal(again.status, 1);
  assert.match(again.stderr, /已存在且未开启覆盖/);

  const forced = run('pack', dir, '-fo', out, '--json');
  assert.equal(forced.status, 0, forced.stderr);
  assert.equal(JSON.parse(forced.stdout).sha256, first.sha256);

  assert.equal(run('pack', dir, '--bogus').status, 1);
  assert.equal(run('pack').status, 1);
});

test('pack refuses publish: never and invalid manifest with exit 1', () => {
  const { t, dir, run } = setup();
  writeFileSync(join(dir, 'SKILL.md'), '---\nname: cli-skill\nversion: 0.3.0\ndescription: d\npublish: never\n---\n');
  const out = join(t, 'never.skill');
  const r = run('pack', dir, '-o', out);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /publish: never/);
  assert.ok(!existsSync(out));

  writeFileSync(join(dir, 'SKILL.md'), '---\nname: cli-skill\nversion: 1.0\ndescription: d\n---\n');
  const bad = run('pack', dir, '-o', out);
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /静态校验未通过/);
});
