import test from 'node:test';
import assert from 'node:assert/strict';
import { parseManifest, validateManifest, parseSemVer, originKind, validateOrigin } from '../dist/contract.js';

const md = (fm) => `---\n${fm}\n---\n\n# T\n`;

test('parses nested openclaw requires', () => {
  const m = parseManifest(md('name: demo\ndescription: d\nversion: 1.2.3\nmetadata:\n  openclaw:\n    requires:\n      bins: [git]\n      env: [HOME]'));
  assert.deepEqual(m.requires, { bins: ['git'], env: ['HOME'] });
  assert.deepEqual(validateManifest(m), []);
});

test('rejects unknown requirement keys', () => {
  assert.throws(() => parseManifest(md('name: demo\ndescription: d\nversion: 1.0.0\nmetadata:\n  openclaw:\n    requires:\n      enviroment: [X]')), /openclaw\.requires 无效/);
});

test('legacy requires needs explicit compatibility', () => {
  assert.throws(() => parseManifest(md('name: demo\ndescription: d\nversion: 1.0.0\nmetadata:\n  requires:\n    bins: [git]')), /legacy-requires/);
  const m = parseManifest(md('name: demo\ndescription: d\nversion: 1.0.0\nmetadata:\n  compatibility: [legacy-requires]\n  requires:\n    bins: [git]'));
  assert.equal(m.legacyRequires, true);
});

test('validateManifest reports blocking issues', () => {
  const m = parseManifest(md('name: Bad_Name\nversion: 1.0\norigin: github\npublish: maybe'));
  const issues = validateManifest(m);
  assert.equal(issues.length, 5);
});

test('semver and origin helpers', () => {
  assert.deepEqual(parseSemVer('1.2.3-rc.1'), { major: 1, minor: 2, patch: 3, prerelease: 'rc.1' });
  assert.throws(() => parseSemVer('v1.2'));
  assert.equal(originKind('opensource:a/b'), 'opensource');
  assert.equal(originKind('managed:local'), 'managed');
  assert.equal(originKind('weird'), 'unknown');
  assert.throws(() => validateOrigin('opensource:a/b/c'));
  validateOrigin('managed:gitlab.com/x');
});
