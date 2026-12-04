import test from 'node:test';
import assert from 'node:assert/strict';
import { bumpVersion, extractVersion, updateSkillVersion } from '../dist/version.js';
import { parseSemVer } from '../dist/contract.js';

test('parseSemVer 合法与非法（移植 TestParseSemVer）', () => {
  for (const [v, maj, min, pat] of [['0.1.0', 0, 1, 0], ['1.0.0', 1, 0, 0], ['1.2.3', 1, 2, 3], ['10.20.30', 10, 20, 30]]) {
    const got = parseSemVer(v);
    assert.deepEqual([got.major, got.minor, got.patch], [maj, min, pat]);
  }
  for (const v of ['v1.0.0', '1.0', '1', 'abc', '1.2.x']) assert.throws(() => parseSemVer(v), /无效的 SemVer/);
});

test('bumpVersion（移植 TestBumpVersion）', () => {
  const ok = [
    ['0.1.0', 'patch', '0.1.1'], ['0.1.0', 'minor', '0.2.0'], ['0.1.0', 'major', '1.0.0'],
    ['1.2.3', 'patch', '1.2.4'], ['1.2.3', 'minor', '1.3.0'], ['1.2.3', 'major', '2.0.0'],
    ['1.2.3', '2.0.0', '2.0.0'], ['1.2.3', 'PATCH', '1.2.4'], ['1.2.3', '2.0.0-rc.1+b5', '2.0.0-rc.1'],
  ];
  for (const [cur, type, want] of ok) assert.equal(bumpVersion(cur, type), want, `${cur} ${type}`);
  assert.throws(() => bumpVersion('1.2.3', 'invalid'), /未知版本升级类型/);
  assert.throws(() => bumpVersion('bad-ver', 'patch'), /当前版本无效/);
});

test('updateSkillVersion 替换顶层 version', () => {
  const input = '---\nname: my-skill\nversion: "0.1.0"\ndescription: An awesome skill\n---\n\n# My Skill Content\n';
  const { updated, oldVersion } = updateSkillVersion(input, '0.1.1');
  assert.equal(oldVersion, '0.1.0');
  assert.equal(updated, input.replace('"0.1.0"', '"0.1.1"'));
});

test('updateSkillVersion 替换 metadata 下的 version', () => {
  const input = '---\nname: my-skill\ndescription: An awesome skill\nmetadata:\n  version: "1.0.0"\n  author: tester\n---\n\n# Content\n';
  const { updated, oldVersion } = updateSkillVersion(input, '1.0.1');
  assert.equal(oldVersion, '1.0.0');
  assert.equal(updated, input.replace('"1.0.0"', '"1.0.1"'));
});

test('updateSkillVersion 无版本时插在 description/name 之后', () => {
  const input = '---\nname: my-skill\ndescription: An awesome skill\n---\n\n# Content\n';
  const { updated, oldVersion } = updateSkillVersion(input, '0.1.0');
  assert.equal(oldVersion, '');
  assert.equal(updated, '---\nname: my-skill\ndescription: An awesome skill\nversion: "0.1.0"\n---\n\n# Content\n');
});

test('updateSkillVersion 无 name/description 时追加到 frontmatter 末尾，保留行尾注释外的正文', () => {
  const input = '---\nlicense: MIT\n---\nbody\n';
  assert.equal(updateSkillVersion(input, '0.1.0').updated, '---\nlicense: MIT\nversion: "0.1.0"\n---\nbody\n');
  const commented = '---\nname: a\nversion: 1.0.0 # keep?\n---\n';
  assert.equal(updateSkillVersion(commented, '1.0.1').updated, '---\nname: a\nversion: "1.0.1"\n---\n');
});

test('updateSkillVersion 缺 frontmatter 或目标版本非法时报错', () => {
  assert.throws(() => updateSkillVersion('# Just markdown\nNo frontmatter here\n', '0.1.0'), /缺少合法的 YAML frontmatter/);
  assert.throws(() => updateSkillVersion('---\nname: a\n---\n', 'v1'), /无效的 SemVer/);
});

test('extractVersion 顶层优先、metadata 兜底、无则 null', () => {
  assert.equal(extractVersion('---\nname: a\nversion: \'2.0.0\'\nmetadata:\n  version: 1.0.0\n---\n'), '2.0.0');
  assert.equal(extractVersion('---\nname: a\nmetadata:\n  version: 1.0.0\n---\n'), '1.0.0');
  assert.equal(extractVersion('---\nname: a\n---\n'), null);
  assert.equal(extractVersion('no fm'), null);
});
