import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildGuildExport } from '../dist/export.js';

function fixture(name, frontmatter, content = '# Skill\n') {
  const dir = mkdtempSync(join(tmpdir(), 'skillhub-export-'));
  const file = join(dir, `${name}.md`);
  writeFileSync(file, `---\nname: ${name}\ndescription: test skill\nversion: 1.0.0\norigin: opensource:test\n${frontmatter}---\n${content}`, 'utf8');
  return { dir, file };
}

const profile = (name, visibility) => ({
  name, version: '1.0.0', lifecycle: 'active', lifecycle_note: '', visibility,
  visibility_note: '', visibility_source: 'explicit', total_uses: 0, success_rate: 0,
  uses_7d: 0, uses_30d: 0, agents: [], unique_agents: 0, last_used_at: '', path: '',
});

const cleanAudit = { ok: true, errorCount: 0, warnCount: 0, findings: [] };

test('exports only open skills with instructions', () => {
  const { dir, file } = fixture('open-skill', '');
  try {
    const skill = { name: 'open-skill', description: 'test skill', version: '1.0.0', scope: '', origin: 'opensource:test', category: 'test', publish: null, path: file };
    const result = buildGuildExport([skill], [profile('open-skill', 'open')], cleanAudit, 'public');
    assert.equal(result.ok, true);
    assert.equal(result.exported.length, 1);
    assert.match(result.exported[0].instructions, /# Skill/);
    assert.equal(result.exported[0].visibility, 'public');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('blocks closed skills and audit errors', () => {
  const { dir, file } = fixture('closed-skill', '');
  try {
    const skill = { name: 'closed-skill', description: 'test skill', version: '1.0.0', scope: '', origin: 'personal:test', category: 'test', publish: null, path: file };
    const audit = { ...cleanAudit, ok: false, errorCount: 1, findings: [{ skill: 'closed-skill', severity: 'error', rule: 'secret-leak', message: 'secret', suggestion: 'remove' }] };
    const result = buildGuildExport([skill], [profile('closed-skill', 'closed')], audit, 'public');
    assert.equal(result.ok, false);
    assert.equal(result.exported.length, 0);
    assert.match(result.blocked[0].reason, /visibility=closed/);
    assert.match(result.blocked[0].reason, /secret-leak/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
