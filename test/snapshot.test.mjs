import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSnapshot, listSnapshots, extractVersion, computeDirectoryHash } from '../dist/snapshot.js';

function fixture() {
  const tmp = mkdtempSync(join(tmpdir(), 'skillhub-snapshot-'));
  const skillDir = join(tmp, 'my-skill');
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(join(skillDir, 'SKILL.md'), '---\nname: my-skill\nversion: "0.1.0"\ndescription: Test skill for snapshot\n---\n\n# Content\n');
  writeFileSync(join(skillDir, 'helper.sh'), '#!/bin/bash\necho hi\n', { mode: 0o755 });
  writeFileSync(join(skillDir, '.DS_Store'), 'junk');
  mkdirSync(join(skillDir, 'node_modules', 'x'), { recursive: true });
  writeFileSync(join(skillDir, 'node_modules', 'x', 'i.js'), '1');
  return { tmp, skillDir };
}

test('createSnapshot copies files, excludes junk and lists back', () => {
  const { tmp, skillDir } = fixture();
  const store = join(tmp, 'snapshots');
  const meta = createSnapshot(skillDir, { storageRoot: store });
  assert.equal(meta.skill_name, 'my-skill');
  assert.equal(meta.version, '0.1.0');
  assert.match(meta.hash, /^[0-9a-f]{64}$/);
  assert.equal(meta.id, `my-skill@${meta.hash.slice(0, 8)}`);
  assert.match(meta.snapshot_dir, /my-skill[\\/]0\.1\.0-\d{8}-\d{6}-[0-9a-f]{8}$/);
  assert.deepEqual(meta.files.map((f) => f.path), ['SKILL.md', 'helper.sh']);
  assert.ok(existsSync(join(meta.snapshot_dir, 'SKILL.md')));
  assert.ok(existsSync(join(meta.snapshot_dir, 'snapshot.json')));
  assert.ok(!existsSync(join(meta.snapshot_dir, '.DS_Store')));
  assert.ok(!existsSync(join(meta.snapshot_dir, 'node_modules')));

  // 不可变：同一目录再次创建必须拒绝
  assert.throws(() => createSnapshot(skillDir, { snapshotDir: meta.snapshot_dir }), /拒绝静默覆盖/);

  const list = listSnapshots('my-skill', [store]);
  assert.equal(list.length, 1);
  assert.equal(list[0].hash, meta.hash);
});

test('directory hash is deterministic and matches snapshot copy', () => {
  const { tmp, skillDir } = fixture();
  const a = computeDirectoryHash(skillDir);
  const meta = createSnapshot(skillDir, { storageRoot: join(tmp, 's') });
  assert.equal(computeDirectoryHash(meta.snapshot_dir).hash, a.hash);
});

test('listSnapshots merges legacy dir read-only, newest first', () => {
  const { tmp, skillDir } = fixture();
  const legacy = join(tmp, 'legacy-ws', 'var', 'skill-snapshots');
  const old = join(legacy, 'my-skill', '0.0.9-20200101-000000-deadbeef');
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, 'snapshot.json'), JSON.stringify({ id: 'my-skill@deadbeef', skill_name: 'my-skill', version: '0.0.9', snapshot_dir: '/moved/away', created_at: '2020-01-01T00:00:00Z', hash: 'deadbeef'.repeat(8), files: [] }));
  const data = join(tmp, 'data');
  const prev = { d: process.env.SKILLHUB_DATA_DIR, c: process.env.SKILLHUB_LEGACY_ROOT };
  process.env.SKILLHUB_DATA_DIR = data;
  process.env.SKILLHUB_LEGACY_ROOT = join(tmp, 'legacy-ws');
  try {
    const meta = createSnapshot(skillDir);
    assert.ok(meta.snapshot_dir.startsWith(join(data, 'skill-snapshots')));
    const list = listSnapshots('my-skill');
    assert.deepEqual(list.map((s) => s.version), ['0.1.0', '0.0.9']);
    assert.equal(list[1].snapshot_dir, old, 'stale recorded path is replaced by the real location');
  } finally {
    for (const [k, v] of [['SKILLHUB_DATA_DIR', prev.d], ['SKILLHUB_LEGACY_ROOT', prev.c]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});

test('extractVersion prefers top-level then nested metadata version', () => {
  assert.equal(extractVersion('---\nname: a\nversion: 1.2.3 # c\n---\n'), '1.2.3');
  assert.equal(extractVersion('---\nname: a\nmetadata:\n  version: "2.0.0"\n---\n'), '2.0.0');
  assert.equal(extractVersion('no frontmatter'), '');
});
