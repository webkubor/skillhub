import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as zlib from 'node:zlib';
import { agentRead } from './agent-read.js';
import { dataDirectory, type UsageStore } from './usage.js';

type Fields = Record<string, unknown>;
const object = (value: unknown): Fields => value && typeof value === 'object' ? value as Fields : {};
function parse(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return undefined; }
}
const fields = (value: unknown) => object(parse(value));
const string = (value: unknown) => typeof value === 'string' ? value : '';
const list = (value: unknown) => Array.isArray(value) ? value.map(object) : [];
const maxBytes = 32 * 1024 * 1024;

function record(store: UsageStore, agent: string, session: string, id: string, path: string, output: unknown, time: number) {
  if (!isAbsolute(path) || basename(path) !== 'SKILL.md' || !Number.isFinite(time)) return;
  const event = agentRead({
    hook_event_name: 'PostToolUse', session_id: session, tool_use_id: id,
    tool_name: 'Read', tool_input: { file_path: path }, tool_response: output,
  }, agent);
  if (event) store.recordRead({ ...event, createdAt: new Date(time).toISOString() });
}

function childDirs(path: string): string[] {
  try {
    return readdirSync(path, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => join(path, entry.name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return [];
  }
}

function hermesReads(store: UsageStore, root: string, since: number) {
  const path = join(root, 'state.db');
  if (!statSync(path, { throwIfNoEntry: false })?.isFile()) return;
  const cursor = 'hermes:' + path;
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const rows = db.prepare(`SELECT id, session_id, role, tool_calls, tool_call_id, tool_name, content, timestamp
      FROM messages WHERE id > ? AND timestamp >= ? AND
      ((role = 'assistant' AND tool_calls IS NOT NULL) OR (role = 'tool' AND tool_name IN ('read_file','skill_view')))
      ORDER BY id`).all(store.codexCursor(cursor).offset, since / 1000);
    const calls = new Map<string, Fields>();
    let highest = 0;
    for (const row of rows) {
      highest = Number(row.id);
      const session = string(row.session_id);
      if (row.role === 'assistant') {
        for (const call of list(parse(row.tool_calls))) {
          calls.set(JSON.stringify([session, call.id]), fields(object(call.function).arguments));
        }
        continue;
      }
      const id = string(row.tool_call_id);
      if (!id) continue;
      const output = fields(row.content);
      if (output.error || output.success === false) continue;
      const args = calls.get(JSON.stringify([session, id]));
      // Hermes can finish the tool after a SkillHub refresh advances past its call.
      // Resolve the exact call from the same session in that case.
      const previous = args ?? list(parse(db.prepare(`SELECT tool_calls FROM messages
        WHERE session_id = ? AND role = 'assistant' AND id < ? AND instr(tool_calls, ?) > 0
        ORDER BY id DESC LIMIT 1`).get(session, Number(row.id), id)?.tool_calls))
        .filter(call => call.id === id).map(call => fields(object(call.function).arguments))[0];
      if (!previous) continue;
      const path = row.tool_name === 'skill_view'
        ? (output.success === true && !previous.file_path && isAbsolute(string(output.skill_dir)) ? join(string(output.skill_dir), 'SKILL.md') : '')
        : string(previous.path);
      record(store, 'hermes', session, id, path, output.content ?? row.content, Number(row.timestamp) * 1000);
    }
    if (highest) store.setCodexCursor(cursor, highest, '');
  } finally { db.close(); }
}

function dshReads(store: UsageStore, session: string, rows: Fields[], since: number) {
  const calls = new Map<string, string>();
  for (const row of rows) {
    const data = object(row.data);
    if (row.type === 'tool/call' && data.name === 'read') {
      calls.set(string(data.callId), string(fields(data.arguments).file_path));
    }
    if (row.type !== 'tool/result' || Number(row.time) < since) continue;
    const output = object(data.message);
    const id = string(output.toolCallId);
    if (!id || output.isError !== false) continue;
    const path = calls.get(id);
    if (path) record(store, 'dsh', session, id, path,
      list(output.content).filter(part => part.type === 'text').map(part => string(part.text)).join('\n'), Number(row.time));
  }
}

function antigravityReads(store: UsageStore, session: string, rows: Fields[], since: number) {
  let commands: Fields[] = [];
  let previous = -1;
  for (const row of rows) {
    const step = Number(row.step_index);
    if (row.type === 'PLANNER_RESPONSE') {
      commands = row.status === 'DONE' ? list(row.tool_calls) : [];
    } else if (row.type === 'GENERIC' && row.status === 'DONE' && step === previous + 1) {
      const command = commands.shift();
      const time = Date.parse(string(row.created_at));
      const content = string(row.content);
      if (command?.name === 'read_file' && time >= since && /^Showing lines \d+-\d+ of \d+/m.test(content)) {
        record(store, 'antigravity', session, String(step), string(object(command.args).Path), content, time);
      }
    } else {
      commands = [];
    }
    previous = step;
  }
}

function decode(path: string): string | undefined {
  if (!path.endsWith('.zstd')) return readFileSync(path, 'utf8');
  // The CLI handles concatenated journal frames on all supported Node versions.
  const result = spawnSync('zstd', ['-dc', '--', path], { encoding: 'utf8', maxBuffer: maxBytes, timeout: 5000 });
  if (result.status === 0) return result.stdout;
  if (typeof zlib.zstdDecompressSync === 'function') {
    try { return zlib.zstdDecompressSync(readFileSync(path), { maxOutputLength: maxBytes }).toString('utf8'); } catch { /* incomplete journal */ }
  }
  return undefined;
}

function collectFile(store: UsageStore, agent: string, session: string, path: string, since: number) {
  const stats = statSync(path, { throwIfNoEntry: false });
  if (!stats?.isFile() || stats.mtimeMs < since || stats.size > maxBytes) return;
  const cursor = agent + ':' + path;
  const mtime = Math.floor(stats.mtimeMs);
  const last = store.codexCursor(cursor);
  if (last.offset === mtime && last.cwd === String(stats.size)) return;
  const text = decode(path);
  if (!text) return;
  const rows = text.split('\n').filter(Boolean).map(line => fields(line));
  if (agent === 'dsh') dshReads(store, session, rows, since);
  else antigravityReads(store, session, rows, since);
  store.setCodexCursor(cursor, mtime, String(stats.size));
}

export function collectLocalAgentReads(store: UsageStore) {
  let since: number;
  try { since = Date.parse(readFileSync(join(dataDirectory(), 'local-agent-reads-since'), 'utf8').trim()); } catch { return; }
  if (!Number.isFinite(since)) return;
  const home = process.env.HOME ?? '';
  const hermes = process.env.HERMES_HOME ?? join(home, '.hermes');
  const dsh = process.env.DSH_HOME ?? join(home, '.dsh');
  const gemini = join(home, '.gemini');
  const collectors = [
    ['Hermes', () => {
      for (const root of [hermes, ...childDirs(join(hermes, 'profiles'))]) hermesReads(store, root, since);
    }],
    ['DSH', () => {
      for (const workspace of childDirs(join(dsh, 'sessions'))) {
        for (const session of childDirs(workspace)) {
          collectFile(store, 'dsh', basename(session), join(session, 'session.v4.jsonl.zstd'), since);
        }
      }
    }],
    ['Antigravity', () => {
      for (const runtime of ['antigravity', 'antigravity-cli', 'antigravity-ide']) {
        for (const session of childDirs(join(gemini, runtime, 'brain'))) {
          collectFile(store, 'antigravity', basename(session),
            join(session, '.system_generated', 'logs', 'transcript_full.jsonl'), since);
        }
      }
    }],
  ] as const;
  for (const [name, collect] of collectors) {
    try { collect(); } catch {
      process.stderr.write(`SkillHub could not collect ${name} read receipts.\n`);
    }
  }
}
