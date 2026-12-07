import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseFrontmatter, scanSkills, doctor } from '../dist/scan.js';

test('parseFrontmatter handles simple quoted and unquoted values', () => {
  const result = parseFrontmatter('---\nname: demo\nversion: "1.2.3"\nscope: company\n---\nbody');
  assert.equal(result.data?.name, 'demo');
  assert.equal(result.data?.version, '1.2.3');
  assert.equal(result.error, undefined);
});

test('parseFrontmatter rejects missing name', () => {
  const result = parseFrontmatter('---\ndescription: no name\n---\nbody');
  assert.equal(result.data, null);
  assert.match(result.error ?? '', /missing name/);
});

test('scanSkills scans nested skills, records category and broken files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'skillhub-test-'));
  await mkdir(join(root, 'devops', 'alpha'), { recursive: true });
  await mkdir(join(root, 'beta'), { recursive: true });
  await writeFile(join(root, 'devops', 'alpha', 'SKILL.md'), '---\nname: alpha\nversion: 1.0.0\npublish: never\n---\nbody');
  await writeFile(join(root, 'beta', 'SKILL.md'), '---\ndescription: broken\n---\nbody');
  const result = await scanSkills({ roots: [root] });
  assert.equal(result.count, 1);
  assert.equal(result.skills[0].name, 'alpha');
  assert.equal(result.skills[0].category, 'devops');
  assert.equal(result.skills[0].publish, 'never');
  assert.equal(result.broken.length, 1);
  assert.equal(result.duplicates.length, 0);
  const report = doctor(result);
  assert.equal(report.ok, false);
  assert.ok(report.problems.some(p => p.includes('broken:')));
});

test('scanSkills skips guofeng dynasty reference docs but keeps genuinely broken skills', async () => {
  const root = await mkdtemp(join(tmpdir(), 'skillhub-dynasty-'));
  const skill = join(root, 'guofeng-portrait');
  await mkdir(join(skill, 'dynasties', 'tang'), { recursive: true });
  await mkdir(join(skill, 'dynasties', 'song'), { recursive: true });
  await writeFile(join(skill, 'SKILL.md'), '---\nname: guofeng-portrait\nversion: 1.0.0\n---\n读 dynasties/<朝代>/SKILL.md');
  await writeFile(join(skill, 'dynasties', 'tang', 'SKILL.md'), '# 唐制\n');
  await writeFile(join(skill, 'dynasties', 'song', 'SKILL.md'), '# 宋制\n');
  await mkdir(join(root, 'dynasties', 'song'), { recursive: true });
  await writeFile(join(root, 'dynasties', 'song', 'SKILL.md'), '# 独立 skill，缺 frontmatter\n');
  await mkdir(join(root, 'other', 'dynasties', 'song'), { recursive: true });
  await writeFile(join(root, 'other', 'SKILL.md'), '---\nname: other\nversion: 1.0.0\n---\nbody');
  await writeFile(join(root, 'other', 'dynasties', 'song', 'SKILL.md'), '# 别的 skill 的引用文档也要报\n');

  const result = await scanSkills({ roots: [root] });
  assert.deepEqual(result.skills.map(s => s.name), ['guofeng-portrait', 'other']);
  assert.equal(result.broken.length, 2);
  assert.ok(result.broken.some(b => b.path.endsWith(join('dynasties', 'song', 'SKILL.md')) && b.path.includes('skillhub-dynasty-')));
  assert.ok(result.broken.some(b => b.path.includes(join('other', 'dynasties', 'song'))));
  assert.equal(doctor(result).ok, false);
});

test('scanSkills reports same-name skills across roots instead of silently shadowing', async () => {
  const rootA = await mkdtemp(join(tmpdir(), 'skillhub-dup-a-'));
  const rootB = await mkdtemp(join(tmpdir(), 'skillhub-dup-b-'));
  await mkdir(join(rootA, 'skill'), { recursive: true });
  await mkdir(join(rootB, 'skill'), { recursive: true });
  await writeFile(join(rootA, 'skill', 'SKILL.md'), '---\nname: same\nversion: 1.0.0\n---\nreal');
  await writeFile(join(rootB, 'skill', 'SKILL.md'), '---\nname: same\nversion: 9.9.9\n---\nfake');

  const result = await scanSkills({ roots: [rootA, rootB] });
  assert.equal(result.count, 1);
  assert.equal(result.duplicates.length, 1);
  assert.equal(result.duplicates[0].name, 'same');
  assert.equal(result.duplicates[0].shadowed.length, 1);
  assert.match(result.duplicates[0].kept, /skillhub-dup-a/);
  assert.match(result.duplicates[0].shadowed[0], /skillhub-dup-b/);

  const report = doctor(result);
  assert.equal(report.ok, false);
  assert.ok(report.problems.some(p => p.startsWith('duplicate-name: same')));
});

test('the local explicit list hides discovery but preserves exact lookup', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'skillhub-explicit-'));
  const previous = process.env.SKILLHUB_EXPLICIT_SKILLS_FILE;
  t.after(() => {
    if (previous === undefined) delete process.env.SKILLHUB_EXPLICIT_SKILLS_FILE;
    else process.env.SKILLHUB_EXPLICIT_SKILLS_FILE = previous;
  });
  process.env.SKILLHUB_EXPLICIT_SKILLS_FILE = join(root, 'explicit.txt');
  await writeFile(process.env.SKILLHUB_EXPLICIT_SKILLS_FILE, '# local\r\n  beta  \r\n');
  for (const name of ['beta', 'beta-extra']) {
    await mkdir(join(root, name));
    await writeFile(join(root, name, 'SKILL.md'), '---\nname: ' + name + '\n---\nbody');
  }
  assert.deepEqual((await scanSkills({ roots: [root] })).skills.map(skill => skill.name), ['beta-extra']);
  assert.deepEqual((await scanSkills({ roots: [root], explicitSkill: 'bet' })).skills.map(skill => skill.name), ['beta-extra']);
  assert.deepEqual((await scanSkills({ roots: [root], explicitSkill: 'beta' })).skills.map(skill => skill.name), ['beta', 'beta-extra']);
});
