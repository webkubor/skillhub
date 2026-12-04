import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { evaluateSkill, extractKeywords, marshalReport } from '../dist/eval.js';

const CLI = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

function makeSkill(skillMD, evals, name = 'eval-skill') {
  const dir = join(mkdtempSync(join(tmpdir(), 'skillhub-eval-')), name);
  mkdirSync(join(dir, 'evals'), { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), skillMD);
  if (evals !== undefined) writeFileSync(join(dir, 'evals', 'evals.json'), evals);
  return dir;
}

// 对应 Go makeEvalFixture
function makeEvalFixture(frontmatterExtra, evals) {
  return makeSkill(`---\nname: eval-skill\nversion: "1.0.0"\n${frontmatterExtra}---\n\n# Eval Skill\n`, evals);
}

const FULL_SKILL = `---
name: eval-skill
version: "0.1.0"
description: "音频降噪与音量均衡。触发条件: 用户要求对音频进行降噪处理。触发词: 降噪、音频处理、音量修复。不应处理视频剪辑。"
metadata:
  openclaw:
    requires:
      bins: [sh]
      env: [PATH]
---

# Eval Skill
`;
const FULL_EVALS = JSON.stringify({
  skill_name: 'eval-skill',
  cases: [
    { id: 'case-positive-1', prompt: '请帮我对这段录音做一次音频降噪', expected_output: '输出降噪后的音频文件', should_trigger: true },
    { id: 'case-negative-1', prompt: '帮我把这个视频切成3段', expected_output: '拒绝触发或转交视频工具', should_trigger: false },
  ],
});

// TestEvalSkill
test('evaluates triggers and openclaw dependencies', () => {
  const res = evaluateSkill(makeSkill(FULL_SKILL, FULL_EVALS));
  assert.equal(res.skill_name, 'eval-skill');
  assert.equal(res.cases.length, 2);
  assert.equal(res.passed, true, JSON.stringify(res.errors));
  assert.equal(res.dependency_checks.length, 2);
  for (const dep of res.dependency_checks) assert.equal(dep.passed, true, dep.message);
  assert.equal('errors' in res, false, 'errors 为空时应省略（Go omitempty）');
});

// TestEvalSkillMissingEvals
test('missing evals.json throws', () => {
  const dir = makeSkill('---\nname: no-evals\n---\n', undefined, 'no-evals');
  assert.throws(() => evaluateSkill(dir), /找不到评测集文件/);
});

// TestEvalSkillRejectsMissingShouldTrigger
test('missing should_trigger yields failed report', () => {
  const dir = makeEvalFixture('description: "触发条件。触发词: 示例任务。"\n', '{"cases":[{"id":"missing-trigger","prompt":"示例任务"}]}');
  const report = evaluateSkill(dir);
  assert.equal(report.passed, false);
  assert.ok(report.errors.length > 0);
});

// TestEvalSkillRejectsMalformedFrontmatterAndEmptyTriggerKeywords
for (const [name, manifest] of Object.entries({
  'malformed-yaml': 'description: [unterminated\n',
  'no-trigger-terms': 'description: a skill with no explicit trigger terms\n',
})) {
  test(`invalid trigger contract fails: ${name}`, () => {
    const dir = makeEvalFixture(manifest, '{"cases":[{"id":"positive","prompt":"arbitrary request","should_trigger":true}]}');
    const report = evaluateSkill(dir);
    assert.equal(report.passed, false);
    assert.ok(report.errors.length > 0);
  });
}

// TestEvalSkillUsesOpenClawDependenciesAndRejectsEmptyEnvironment
test('empty required env value is not ready', () => {
  const envName = 'CS_SKILL_TEST_REQUIRED_ENV';
  const prev = process.env[envName];
  process.env[envName] = '';
  try {
    const dir = makeEvalFixture(`description: "触发条件。触发词: 示例任务。"\nmetadata:\n  openclaw:\n    requires:\n      bins: [sh]\n      env: [${envName}]\n`,
      '{"cases":[{"id":"positive","prompt":"示例任务","should_trigger":true},{"id":"negative","prompt":"普通闲聊","should_trigger":false}]}');
    const report = evaluateSkill(dir);
    assert.equal(report.passed, false);
    assert.equal(report.dependency_checks.length, 2);
    assert.equal(report.dependency_checks[0].passed, true);
    assert.equal(report.dependency_checks[1].passed, false);
  } finally {
    if (prev === undefined) delete process.env[envName]; else process.env[envName] = prev;
  }
});

// 以下为 TS 移植新增的对齐用例
test('anyBins passes when any candidate exists, one result per group', () => {
  const dir = makeEvalFixture('description: "触发词: 示例任务。"\nmetadata:\n  openclaw:\n    requires:\n      anyBins: [definitely-not-a-bin-xyz, sh]\n',
    '{"skill_name":"eval-skill","cases":[{"id":"p","prompt":"示例任务","should_trigger":true}]}');
  const report = evaluateSkill(dir);
  assert.equal(report.dependency_checks.length, 1);
  assert.equal(report.dependency_checks[0].kind, 'anyBin');
  assert.equal(report.dependency_checks[0].name, 'definitely-not-a-bin-xyz|sh');
  assert.equal(report.dependency_checks[0].passed, true);
  assert.equal(report.passed, true, JSON.stringify(report.errors));
});

test('unknown fields in evals.json are rejected (DisallowUnknownFields)', () => {
  const dir = makeEvalFixture('description: "触发词: 示例任务。"\n', '{"skill_name":"eval-skill","cases":[{"id":"p","prompt":"示例任务","should_trigger":true,"shouldTrigger":true}]}');
  assert.throws(() => evaluateSkill(dir), /解析 evals.json 失败/);
});

test('no deps and no cases marshal as null like Go nil slices', () => {
  const dir = makeEvalFixture('description: "触发词: 示例任务。"\n', '{"skill_name":"eval-skill","cases":[]}');
  const json = JSON.parse(marshalReport(evaluateSkill(dir)));
  assert.equal(json.dependency_checks, null);
  assert.equal(json.cases, null);
  assert.equal(json.passed, false);
  assert.deepEqual(Object.keys(json), ['skill_name', 'version', 'total_cases', 'passed_cases', 'dependency_checks', 'cases', 'errors', 'passed']);
});

test('keyword extraction keeps single CJK char (Go byte length) and trigger list', () => {
  assert.deepEqual(extractKeywords('说明。触发词: 修、a、Foo/bar。其他', ['Deploy']), ['deploy', '修', 'foo', 'bar']);
});

test('cli eval: path target, --json, exit codes', () => {
  const ok = makeSkill(FULL_SKILL, FULL_EVALS);
  const pass = spawnSync(process.execPath, [CLI, 'eval', ok, '--json'], { encoding: 'utf8' });
  assert.equal(pass.status, 0, pass.stderr);
  assert.equal(JSON.parse(pass.stdout).passed, true);

  const bad = makeEvalFixture('description: "触发词: 示例任务。"\n', '{"skill_name":"eval-skill","cases":[{"id":"n","prompt":"示例任务","should_trigger":false}]}');
  const fail = spawnSync(process.execPath, [CLI, 'eval', bad, '--json'], { encoding: 'utf8' });
  assert.equal(fail.status, 1);
  assert.equal(JSON.parse(fail.stdout).passed, false);
  assert.match(fail.stderr, /评测未通过/);

  const usage = spawnSync(process.execPath, [CLI, 'eval'], { encoding: 'utf8' });
  assert.equal(usage.status, 1);
});

test('cli eval: resolves skill by name under --root', () => {
  const dir = makeSkill(FULL_SKILL, FULL_EVALS);
  const root = join(dir, '..');
  const res = spawnSync(process.execPath, [CLI, 'eval', 'eval-skill', '--root', root], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /eval-skill/);
  const missing = spawnSync(process.execPath, [CLI, 'eval', 'no-such-skill-xyz', '--root', root], { encoding: 'utf8' });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /未找到 Skill/);
});
