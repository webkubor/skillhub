import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as zlib from 'node:zlib';
import { test } from 'node:test';

test('local clients count confirmed skill bodies only and deduplicate repeated refreshes', () => {
  const root = mkdtempSync(join(tmpdir(), 'skillhub-local-read-'));
  const home = join(root, 'home');
  const data = join(root, 'data');
  const hermes = join(home, '.hermes');
  const dsh = join(home, '.dsh', 'sessions', 'workspace', 'session-1', 'session.v4.jsonl.zstd');
  const agy = join(home, '.gemini', 'antigravity-cli', 'brain', 'agy-1', '.system_generated', 'logs', 'transcript_full.jsonl');
  const skill = join(root, 'SKILL.md');
  const now = Date.now();
  const iso = new Date(now).toISOString();
  const body = 'Read this verified instruction before continuing.';
  for (const dir of [data, hermes, dirname(dsh), dirname(agy)]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(data, 'local-agent-reads-since'), new Date(now - 1000).toISOString());
  writeFileSync(skill, '---\nname: demo\n---\n' + body);
  const journal = (rows) => rows.map(row => JSON.stringify(row)).join('\n') + '\n';

  const db = new DatabaseSync(join(hermes, 'state.db'));
  db.exec('CREATE TABLE messages(id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, tool_calls TEXT, tool_call_id TEXT, tool_name TEXT, content TEXT, timestamp REAL)');
  const insert = db.prepare('INSERT INTO messages VALUES (NULL, ?, ?, ?, ?, ?, ?, ?)');
  insert.run('h1', 'assistant', JSON.stringify([{ id: 'hread', function: { name: 'read_file', arguments: JSON.stringify({ path: skill }) } }]), null, null, null, now / 1000);
  insert.run('h1', 'tool', null, 'hread', 'read_file', JSON.stringify({ content: body }), now / 1000);
  db.close();

  const dshContent = journal([
    { type: 'tool/call', time: now, data: { name: 'read', callId: 'dread', arguments: JSON.stringify({ file_path: skill }) } },
    { type: 'tool/result', time: now, data: { message: { toolCallId: 'dread', isError: true, content: [{ type: 'text', text: body }] } } },
    { type: 'tool/result', time: now, data: { message: { toolCallId: 'dread', isError: false, content: [{ type: 'text', text: body }] } } },
  ]);
  const compressed = typeof zlib.zstdCompressSync === 'function'
    ? zlib.zstdCompressSync(Buffer.from(dshContent))
    : spawnSync('zstd', ['-c'], { input: dshContent }).stdout;
  if (compressed?.length) writeFileSync(dsh, compressed);

  const read = [{ name: 'read_file', args: { Path: skill } }];
  writeFileSync(agy, journal([
    { type: 'PLANNER_RESPONSE', status: 'DONE', step_index: 1, tool_calls: read },
    { type: 'GENERIC', status: 'DONE', step_index: 2, created_at: iso, content: '88 lines, 4591 bytes' },
    { type: 'PLANNER_RESPONSE', status: 'DONE', step_index: 3, tool_calls: read },
    { type: 'GENERIC', status: 'DONE', step_index: 4, created_at: iso, content: 'Showing lines 1-4 of 4\n4: ' + body },
  ]));
  const command = (...args) => {
    const result = spawnSync(process.execPath, ['dist/cli.js', ...args, '--json'], {
      env: { ...process.env, HOME: home, SKILLHUB_DATA_DIR: data, HERMES_HOME: hermes, DSH_HOME: join(home, '.dsh') },
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  assert.equal(command('scan', '--root', root).count, 1);
  assert.deepEqual(command('stats'), []);
  const expected = compressed?.length ? ['antigravity', 'dsh', 'hermes'] : ['antigravity', 'hermes'];
  const reads = command('reads');
  assert.deepEqual(reads.map(row => row.agent).sort(), expected);
  assert.deepEqual(command('reads'), reads);
  assert.deepEqual(command('stats'), []);
});
