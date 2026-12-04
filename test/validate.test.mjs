import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { checkRecommendedFields, checkSkillBody, checkAdjacentFiles, collectValidateTargets, validateSkill } from '../dist/validate.js';

const CLI = new URL('../dist/cli.js', import.meta.url).pathname;
const cli = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

function skillDir(root, name, content, extras = true) {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), content);
  if (extras) {
    writeFileSync(join(dir, 'README.md'), '# r\n');
    writeFileSync(join(dir, 'LICENSE'), 'MIT\n');
    mkdirSync(join(dir, 'evals'));
  }
  return dir;
}

const GOOD = '---\nname: good-skill\ndescription: d\nversion: 1.0.0\nlicense: MIT\n---\n\n# Good\n';

test('合规 Skill 通过且无告警', () => {
  const dir = skillDir(mkdtempSync(join(tmpdir(), 'skillhub-val-')), 'good-skill', GOOD);
  const r = validateSkill(join(dir, 'SKILL.md'));
  assert.equal(r.passed, true);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  assert.equal(r.name, 'good-skill');
});

test('阻断错误来自 validateManifest；license 只是黄灯（移植 checkRecommendedFields 用例）', () => {
  assert.deepEqual(checkRecommendedFields({ license: 'MIT' }), []);
  assert.equal(checkRecommendedFields({}).length, 1);
  const dir = skillDir(mkdtempSync(join(tmpdir(), 'skillhub-val-')), 'bad', '---\nname: Bad_Name\nversion: 1.0\n---\n# B\n');
  const r = validateSkill(join(dir, 'SKILL.md'));
  assert.equal(r.passed, false);
  assert.ok(r.errors.some((e) => e.includes('不安全或无效的 Skill name')));
  assert.ok(r.errors.some((e) => e.includes('缺少必填字段: description')));
  assert.ok(r.errors.some((e) => e.startsWith('version 无效')));
  assert.ok(r.warnings.includes('建议添加 license 字段（如 MIT）'));
});

test('frontmatter 解析失败直接判失败，name 取目录名', () => {
  const dir = skillDir(mkdtempSync(join(tmpdir(), 'skillhub-val-')), 'nofm', '# no fm\n');
  const r = validateSkill(join(dir, 'SKILL.md'));
  assert.equal(r.passed, false);
  assert.equal(r.name, 'nofm');
  assert.match(r.errors[0], /缺少完整 YAML frontmatter/);
});

test('旧版 metadata.requires 给迁移告警', () => {
  const dir = skillDir(mkdtempSync(join(tmpdir(), 'skillhub-val-')), 'legacy',
    '---\nname: legacy\ndescription: d\nversion: 1.0.0\nlicense: MIT\nmetadata:\n  compatibility: [legacy-requires]\n  requires:\n    bins: [git]\n---\n# L\n');
  const r = validateSkill(join(dir, 'SKILL.md'));
  assert.equal(r.passed, true);
  assert.ok(r.warnings.some((w) => w.includes('metadata.openclaw.requires')));
});

test('checkAdjacentFiles 缺 README/LICENSE/evals 各报一条', () => {
  const dir = skillDir(mkdtempSync(join(tmpdir(), 'skillhub-val-')), 'bare', GOOD, false);
  assert.equal(checkAdjacentFiles(dir).length, 3);
});

test('checkSkillBody 检出正文更新日志与缺 H1（移植 TestCheckSkillBodyFlagsChangelog）', () => {
  const dir = skillDir(mkdtempSync(join(tmpdir(), 'skillhub-val-')), 'cl',
    '---\nname: changelog-leak-skill\nversion: 1.0.0\ndescription: bad practice\n---\n\n# My Skill\n\n## 概述\n正文内容\n\n## 更新日志 (不该放在正文消耗 Token)\n- v1.0.0: 初始版本\n');
  const warns = checkSkillBody(join(dir, 'SKILL.md'));
  assert.ok(warns.some((w) => w.includes('CHANGELOG.md')), String(warns));
  const noH1 = skillDir(mkdtempSync(join(tmpdir(), 'skillhub-val-')), 'noh1', '---\nname: a\n---\n## only h2\n');
  assert.deepEqual(checkSkillBody(join(noH1, 'SKILL.md')), ['建议正文以 # 标题开头']);
});

test('collectValidateTargets：目录递归跳过隐藏目录与 node_modules，非 SKILL.md 文件报错', async () => {
  const root = mkdtempSync(join(tmpdir(), 'skillhub-val-'));
  skillDir(root, 'b-skill', GOOD);
  skillDir(root, 'a-skill', GOOD);
  skillDir(join(root, '.hidden'), 'x', GOOD);
  skillDir(join(root, 'node_modules'), 'y', GOOD);
  const files = await collectValidateTargets(root);
  assert.equal(files.length, 2);
  assert.ok(files[0].includes('a-skill'));
  writeFileSync(join(root, 'note.txt'), 'x');
  await assert.rejects(collectValidateTargets(join(root, 'note.txt')), /必须是目录或 SKILL\.md/);
  await assert.rejects(collectValidateTargets(mkdtempSync(join(tmpdir(), 'skillhub-empty-'))), /未找到 SKILL\.md/);
  await assert.rejects(collectValidateTargets('no-such-skill-xyz', [root]), /找不到目标/);
});

test('CLI：通过返回 0，阻断返回 1；可按名字查找；--json', () => {
  const root = mkdtempSync(join(tmpdir(), 'skillhub-val-'));
  const good = skillDir(root, 'good-skill', GOOD);
  const ok = cli(['validate', good]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /✅ 通过  good-skill/);

  const byName = cli(['validate', 'good-skill', '--root', root, '--json']);
  assert.equal(byName.status, 0, byName.stderr);
  assert.equal(JSON.parse(byName.stdout)[0].passed, true);

  skillDir(root, 'broken', '---\nname: broken\n---\n# X\n');
  const bad = cli(['validate', root]);
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /❌ 不合规  broken/);
  assert.match(bad.stderr, /Error: 发现阻断性 Skill 错误/);
});
