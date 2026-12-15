import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { auditSkillVersions, debtJSON, renderDebt } from '../dist/debt.js';

test('只算自有欠账，第三方豁免（移植 TestSkillDebtAuditCountsOwnDebtOnly）', () => {
  const a = auditSkillVersions([
    { name: 'own-a', version: '1.0.0', origin: 'managed:workspace' },
    { name: 'own-b', version: '2.1.0', origin: 'private' },
    { name: 'own-c', version: null, origin: '' },
    { name: 'tp-a', version: null, origin: 'opensource:foo/bar' },
    { name: 'tp-b', version: null, origin: 'opensource:baz/qux' },
  ]);
  assert.equal(a.total, 5);
  assert.equal(a.own, 3);
  assert.equal(a.third_party, 2);
  assert.equal(a.with_version, 2);
  assert.equal(a.own_with_version, 2);
  assert.equal(a.debt_count, 1);
  assert.deepEqual(a.debt, ['own-c']);
  assert.equal(a.third_party_without_version, 2);
});

test('脏 origin 单列 unknown，无 version 仍计欠账（移植 TestSkillDebtAuditUnknownOriginNotCounted）', () => {
  const a = auditSkillVersions([{ name: 'weird', version: null, origin: 'bogus:value' }]);
  assert.equal(a.unknown, 1);
  assert.equal(a.own, 0);
  assert.equal(a.third_party, 0);
  assert.equal(a.debt_count, 1);
  assert.match(renderDebt(a), /origin 值非法 1 个/);
});

test('originOf 覆盖优先于 SKILL.md；JSON 键名与 cs 一致', () => {
  const a = auditSkillVersions(
    [{ name: 'x', version: null, origin: 'private' }, { name: 'tp', version: '1.0.0', origin: 'opensource:a/b' }],
    (s) => (s.name === 'x' ? 'opensource:a/x' : undefined),
  );
  assert.equal(a.debt_count, 0);
  assert.equal(a.with_version, 1);
  assert.equal(a.own_with_version, 0);
  assert.deepEqual(Object.keys(debtJSON(a)), ['total', 'own', 'third_party', 'unknown_origin', 'with_version', 'debt_count', 'debt', 'third_party_exempt', 'unregistered']);
  assert.match(renderDebt(a), /没有版本欠账/);
});

test('CLI：skillhub debt --json 按扫描根统计', () => {
  const root = mkdtempSync(join(tmpdir(), 'skillhub-debt-'));
  const add = (name, fm) => {
    mkdirSync(join(root, name));
    writeFileSync(join(root, name, 'SKILL.md'), `---\nname: ${name}\ndescription: d\n${fm}---\n# T\n`);
  };
  add('mine-ok', 'version: 1.0.0\n');
  add('mine-debt', '');
  add('upstream', 'origin: opensource:o/r\n');
  const CLI = new URL('../dist/cli.js', import.meta.url).pathname;
  const r = spawnSync(process.execPath, [CLI, 'debt', '--json', '--root', root], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.total, 3);
  assert.deepEqual(out.debt, ['mine-debt']);
  assert.equal(out.third_party_exempt, 1);
  const text = spawnSync(process.execPath, [CLI, 'debt', '--root', root], { encoding: 'utf8' });
  assert.match(text.stdout, /真欠账 1 个（补版本：skillhub bump <name> --initial 1\.0\.0 --write）/);
});

test('rootClass：运行时目录里的未登记副本不算欠账，第三方根按豁免', () => {
  const a = auditSkillVersions(
    [{ name: 'own', version: null, origin: 'private', path: '/src/own' }, { name: 'copy', version: null, origin: 'private', path: '/rt/copy' }, { name: 'vendor', version: null, origin: 'private', path: '/vendor/v' }],
    undefined,
    (s) => (s.path.startsWith('/src') ? 'own' : s.path.startsWith('/vendor') ? 'third' : 'none'),
  );
  assert.deepEqual(a.debt, ['own']);
  assert.deepEqual(a.unregistered, ['copy']);
  assert.equal(a.third_party_without_version, 1);
});
