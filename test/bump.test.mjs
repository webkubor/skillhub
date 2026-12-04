import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { runBump } from '../dist/bump.js';

const CLI = new URL('../dist/cli.js', import.meta.url).pathname;
const cli = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

function fixture(fm) {
  const root = mkdtempSync(join(tmpdir(), 'skillhub-bump-'));
  const dir = join(root, 'demo-skill');
  mkdirSync(dir);
  const md = join(dir, 'SKILL.md');
  writeFileSync(md, `---\n${fm}\n---\n\n# Demo Skill\n`);
  return { root, dir, md };
}

test('预览不改文件，--write 才落地，可连续升级（移植 TestSkillBumpCommand）', async () => {
  const { md } = fixture('name: demo-skill\nversion: "0.1.0"\ndescription: Bump test');
  const preview = await runBump(md, 'patch');
  assert.equal(preview.next_version, '0.1.1');
  assert.equal(preview.written, false);
  assert.match(readFileSync(md, 'utf8'), /version: "0\.1\.0"/);

  await runBump(md, 'patch', { write: true });
  assert.match(readFileSync(md, 'utf8'), /version: "0\.1\.1"/);
  const minor = await runBump(md, 'minor', { write: true });
  assert.equal(minor.previous_version, '0.1.1');
  assert.match(readFileSync(md, 'utf8'), /version: "0\.2\.0"/);
});

test('无版本时必须 --initial；有版本时不接受 --initial；不给类型只报当前版本', async () => {
  const bare = fixture('name: demo-skill\ndescription: d');
  await assert.rejects(runBump(bare.dir, 'patch'), /尚未定义版本号/);
  await assert.rejects(runBump(bare.dir, undefined, { initial: '1.0' }), /初始版本号无效/);
  const init = await runBump(bare.dir, undefined, { initial: '0.1.0', write: true });
  assert.equal(init.bump_type, 'initial');
  assert.equal(init.previous_version, '');
  assert.match(readFileSync(bare.md, 'utf8'), /description: d\nversion: "0\.1\.0"/);

  await assert.rejects(runBump(bare.dir, undefined, { initial: '0.2.0' }), /不可使用 --initial/);
  const cur = await runBump(bare.dir, undefined);
  assert.equal(cur.current_version, '0.1.0');
});

test('目录无 SKILL.md、找不到名字时报错', async () => {
  const root = mkdtempSync(join(tmpdir(), 'skillhub-bump-empty-'));
  await assert.rejects(runBump(root, 'patch'), /未找到 SKILL\.md/);
  await assert.rejects(runBump('no-such-skill-xyz', 'patch', { roots: [root] }), /未找到 Skill/);
});

test('CLI：按名字查找、-w 写入、--json 输出，与 cs 参数兼容', () => {
  const { root, md } = fixture('name: demo-skill\nversion: 1.0.0\ndescription: d');
  const r = cli(['bump', 'demo-skill', 'minor', '-w', '--json', '--root', root]);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepEqual({ ...out, path: undefined }, {
    skill: 'demo-skill', path: undefined, previous_version: '1.0.0', next_version: '1.1.0', bump_type: 'minor', written: true,
  });
  assert.match(readFileSync(md, 'utf8'), /version: "1\.1\.0"/);

  const preview = cli(['bump', md, 'patch']);
  assert.equal(preview.status, 0);
  assert.match(preview.stdout, /预览：Skill 'demo-skill' 1\.1\.0 → 1\.1\.1 \(patch\)/);

  const bad = cli(['bump', md, 'huge']);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /^Error: 未知版本升级类型/m);

  const bare = fixture('name: demo-skill\ndescription: d');
  const init = cli(['bump', bare.dir, '--initial=0.1.0', '--write']);
  assert.equal(init.status, 0, init.stderr);
  assert.match(readFileSync(bare.md, 'utf8'), /version: "0\.1\.0"/);
});
