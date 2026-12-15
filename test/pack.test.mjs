import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { packageSkill, packScopeGuard, sensitivePublishPath, isPublishPathAllowed } from '../dist/pack.js';

const tmp = (p = 'skillhub-pack-') => mkdtempSync(join(tmpdir(), p));

/** 读 zip 中央目录，解出 { name, mode, data }。顺带校验格式。 */
function readZip(file) {
  const buf = readFileSync(file);
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(eocd >= 0, 'missing EOCD');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let i = 0; i < count; i += 1) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const attrs = buf.readUInt32LE(p + 38);
    const off = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    const lNameLen = buf.readUInt16LE(off + 26);
    const lExtraLen = buf.readUInt16LE(off + 28);
    const start = off + 30 + lNameLen + lExtraLen;
    out.push({ name, mode: (attrs >>> 16) & 0o777, data: inflateRawSync(buf.subarray(start, start + csize)) });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

function writeFixture(dir, name, version, extra = '') {
  const v = version ? `version: "${version}"\n` : '';
  writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${name}\n${v}description: sample\n${extra}---\n\n# Sample\n`);
}

function put(root, rel, content = 'x', mode) {
  const path = join(root, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, mode ? { mode } : undefined);
}

test('deterministic packaging: identical sha256, excludes junk, normalized modes', () => {
  const t = tmp();
  const skillDir = join(t, 'sample-skill');
  mkdirSync(join(skillDir, 'scripts'), { recursive: true });
  writeFixture(skillDir, 'sample-skill', '1.0.0');
  put(skillDir, 'scripts/run.sh', '#!/bin/bash\necho ok\n', 0o700);
  put(skillDir, 'references/a.md', 'ref');
  put(skillDir, '.DS_Store', 'junk');
  put(skillDir, '.git/HEAD', 'ref: refs/heads/main');
  put(skillDir, 'scripts/node_modules/x.js', 'nope');

  const out1 = join(t, 'out1.skill');
  const out2 = join(t, 'out2.skill');
  const pkg1 = packageSkill(skillDir, { outputFile: out1 });
  const pkg2 = packageSkill(skillDir, { outputFile: out2 });
  assert.equal(pkg1.sha256, pkg2.sha256, 'two independent packs must be byte-identical');
  assert.deepEqual(readFileSync(out1), readFileSync(out2));
  assert.deepEqual(pkg1.archive_files, ['sample-skill/SKILL.md', 'sample-skill/references/a.md', 'sample-skill/scripts/run.sh']);
  assert.equal(pkg1.file_count, 3);

  const entries = readZip(out1);
  assert.deepEqual(entries.map((e) => e.name), pkg1.archive_files);
  assert.equal(entries.find((e) => e.name.endsWith('run.sh')).mode, 0o755);
  assert.equal(entries.find((e) => e.name.endsWith('SKILL.md')).mode, 0o644);
  assert.equal(entries.find((e) => e.name.endsWith('run.sh')).data.toString(), '#!/bin/bash\necho ok\n');

  const unzip = spawnSync('unzip', ['-tq', out1], { encoding: 'utf8' });
  if (!unzip.error) assert.equal(unzip.status, 0, unzip.stdout + unzip.stderr);

  // 已存在且未开 overwrite → 拒绝；开了 → 放行
  assert.throws(() => packageSkill(skillDir, { outputFile: out1 }), /已存在且未开启覆盖/);
  assert.equal(packageSkill(skillDir, { outputFile: out1, overwrite: true }).sha256, pkg1.sha256);
});

test('default output goes to <skill>/dist and is not re-packed', () => {
  const dir = tmp();
  writeFixture(dir, 'valid-skill', '1.2.3');
  const res = packageSkill(dir);
  assert.equal(res.output_file, join(dir, 'dist', 'valid-skill-1.2.3.skill'));
  const again = packageSkill(dir, { overwrite: true });
  assert.equal(again.sha256, res.sha256);
});

test('rejects unsafe names', () => {
  for (const name of ['../escape', 'Bad_Name', 'a/b']) {
    const dir = tmp();
    writeFixture(dir, JSON.stringify(name), '1.0.0');
    assert.throws(() => packageSkill(dir, { outputFile: join(tmp(), 'p.skill') }), /契约校验失败|不安全/, name);
  }
});

test('requires a valid version and writes no artifact otherwise', () => {
  for (const version of ['', 'v1.0.0', '1.0', 'latest']) {
    const dir = tmp();
    writeFixture(dir, 'valid-skill', version);
    const out = join(tmp(), 'package.skill');
    assert.throws(() => packageSkill(dir, { outputFile: out }), /version/);
    assert.ok(!existsSync(out));
  }
});

test('rejects sensitive files fail-closed', () => {
  for (const rel of ['.env', '.env.production', 'secrets/token.txt', 'private/notes.md', 'credentials.json', 'scripts/deploy.pem', 'references/id_rsa']) {
    const dir = tmp();
    writeFixture(dir, 'valid-skill', '1.0.0');
    put(dir, rel, 'sensitive');
    const out = join(tmp(), 'package.skill');
    assert.throws(() => packageSkill(dir, { outputFile: out }), /敏感/, rel);
    assert.ok(!existsSync(out), rel);
  }
});

test('rejects symlinks', () => {
  const dir = tmp();
  writeFixture(dir, 'valid-skill', '1.0.0');
  mkdirSync(join(dir, 'scripts'));
  symlinkSync('/etc/hosts', join(dir, 'scripts', 'hosts'));
  assert.throws(() => packageSkill(dir, { outputFile: join(tmp(), 'p.skill') }), /符号链接/);
});

test('includes only the publish allowlist', () => {
  const dir = tmp();
  writeFixture(dir, 'valid-skill', '1.0.0');
  put(dir, 'scratch.txt', 'local only');
  put(dir, 'notes/todo.md', 'local only');
  put(dir, 'README.md', 'readme');
  put(dir, 'evals/evals.json', '{}');
  const out = join(tmp(), 'package.skill');
  const res = packageSkill(dir, { outputFile: out });
  assert.deepEqual(res.archive_files, ['valid-skill/README.md', 'valid-skill/SKILL.md', 'valid-skill/evals/evals.json']);
  assert.equal(isPublishPathAllowed('scratch.txt'), false);
  assert.equal(isPublishPathAllowed('templates/x.md'), true);
  assert.equal(sensitivePublishPath('assets/my-secret-logo.png'), true);
  assert.equal(sensitivePublishPath('references/guide.md'), false);
});

test('explicit output inside skill root is rejected', () => {
  const dir = tmp();
  writeFixture(dir, 'valid-skill', '1.0.0');
  assert.throws(() => packageSkill(dir, { outputFile: join(dir, 'assets', 'x.skill') }), /不能位于 Skill 根目录内/);
});

test('publish: never is refused by both the guard and the packager', () => {
  const dir = tmp();
  writeFixture(dir, 'valid-skill', '1.0.0', 'publish: never\n');
  assert.throws(() => packScopeGuard(dir, 'valid-skill'), /publish: never/);
  assert.throws(() => packageSkill(dir, { outputFile: join(tmp(), 'p.skill') }), /publish: never/);
});

test('scope guard: company scope blocked, traces blocked unless personal', () => {
  const prev = { ...process.env };
  const t = tmp();
  process.env.SKILLHUB_DATA_DIR = join(t, 'data');
  process.env.SKILLHUB_LEGACY_ROOT = '';
  process.env.SKILLHUB_COMPANY_TRACES_FILE = join(t, 'traces.txt');
  try {
    const company = tmp();
    writeFixture(company, 'co-skill', '1.0.0', 'scope: company\n');
    assert.throws(() => packScopeGuard(company, 'co-skill'), /scope: company/);

    const bad = tmp();
    writeFixture(bad, 'bad-scope', '1.0.0', 'scope: team\n');
    assert.throws(() => packScopeGuard(bad, 'bad-scope'), /不是合法值/);

    const leaky = tmp();
    writeFixture(leaky, 'leaky', '1.0.0');
    put(leaky, 'references/a.md', 'deploy to acme-internal.example');
    // 未配置词表：跳过扫描并告知调用方
    assert.deepEqual(packScopeGuard(leaky, 'leaky'), { traceScanSkipped: true });
    writeFileSync(process.env.SKILLHUB_COMPANY_TRACES_FILE, '# comment\nacme-internal\n');
    assert.throws(() => packScopeGuard(leaky, 'leaky'), /公司痕迹/);

    // 登记表声明 personal 后放行
    writeFileSync(join(t, 'scopes.json'), JSON.stringify({ skills: [{ name: 'leaky', scope: 'personal' }] }));
    process.env.SKILLHUB_SCOPES_FILE = join(t, 'scopes.json');
    assert.deepEqual(packScopeGuard(leaky, 'leaky'), { traceScanSkipped: false });
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in prev)) delete process.env[k];
    Object.assign(process.env, prev);
  }
});
