import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { estimateTokens, compareSkillDirectories, computeSimpleDiff } from '../dist/diff.js';

test('estimateTokens ranges match Go cases', () => {
  const cases = [
    ['', 0, 0],
    ['Hello world this is a test prompt.', 5, 15],
    ['这是一个测试提示词，用于计算技能的正文长度。', 15, 35],
    ['调用 cs skill diff 对比两版 SKILL.md 的 token 变化。', 15, 40],
  ];
  for (const [text, min, max] of cases) {
    const got = estimateTokens(text);
    assert.ok(got >= min && got <= max, `${text}: ${got} not in [${min}, ${max}]`);
  }
  assert.equal(estimateTokens('abcd'), 1);
  assert.equal(estimateTokens('中'), 2);
});

test('compareSkillDirectories reports added/deleted/modified and versions', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'skillhub-diff-'));
  const base = join(tmp, 'base');
  const target = join(tmp, 'target');
  mkdirSync(base);
  mkdirSync(target);
  writeFileSync(join(base, 'SKILL.md'), '---\nname: my-skill\nversion: "0.1.0"\ndescription: Test skill\n---\n\n# My Skill\n\nThis is the initial version with lots of details.\nLine to be deleted.\nShared line.\n');
  writeFileSync(join(base, 'old-script.sh'), '#!/bin/bash\necho old\n');
  writeFileSync(join(target, 'SKILL.md'), '---\nname: my-skill\nversion: "0.2.0"\ndescription: Test skill\n---\n\n# My Skill\n\nThis is the initial version with lots of details.\nShared line.\nLine newly added.\n');
  writeFileSync(join(target, 'new-script.sh'), '#!/bin/bash\necho new\n');

  const res = compareSkillDirectories(base, target);
  assert.equal(res.skill_name, 'my-skill');
  assert.equal(res.baseline_version, '0.1.0');
  assert.equal(res.target_version, '0.2.0');
  assert.deepEqual(res.added_files, ['new-script.sh']);
  assert.deepEqual(res.deleted_files, ['old-script.sh']);
  assert.equal(res.modified_files.length, 1);
  assert.equal(res.modified_files[0].path, 'SKILL.md');
  assert.match(res.modified_files[0].diff_text, /^-Line to be deleted\.$/m);
  assert.match(res.modified_files[0].diff_text, /^\+Line newly added\.$/m);
  assert.equal(res.token_delta, res.target_tokens - res.baseline_tokens);
});

test('identical dirs produce null lists like Go nil slices', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'skillhub-diff-'));
  for (const d of ['a', 'b']) {
    mkdirSync(join(tmp, d));
    writeFileSync(join(tmp, d, 'SKILL.md'), '---\nname: same\nversion: 1.0.0\n---\n');
  }
  const res = compareSkillDirectories(join(tmp, 'a'), join(tmp, 'b'));
  assert.equal(res.added_files, null);
  assert.equal(res.deleted_files, null);
  assert.equal(res.modified_files, null);
  assert.equal(res.token_delta_pct, 0);
});

test('computeSimpleDiff header and replacement', () => {
  const d = computeSimpleDiff('f.md', 'a\nb\n', 'a\nc\n');
  assert.equal(d, '--- a/f.md\n+++ b/f.md\n-b\n+c');
});
