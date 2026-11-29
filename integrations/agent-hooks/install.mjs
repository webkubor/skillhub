import { readFileSync, writeFileSync, mkdirSync, statSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';

const data = process.env.SKILLHUB_DATA_DIR ?? join(homedir(), '.local', 'state', 'skillhub');
mkdirSync(data, { recursive: true, mode: 0o700 });
try {
  writeFileSync(join(data, 'codex-reads-since'), new Date().toISOString() + '\n', { mode: 0o600, flag: 'wx' });
  console.log('codex: 已启用后续工具回执采集');
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
}

try {
  writeFileSync(join(data, 'local-agent-reads-since'), new Date().toISOString() + '\n', { mode: 0o600, flag: 'wx' });
  console.log('Hermes、DSH、Antigravity: 已启用后续工具回执采集');
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
}

const launcher = process.argv[2] ?? join(homedir(), '.local', 'bin', 'skillhub');
const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
for (const [agent, file, matcher] of [
  ['codex', join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'hooks.json'), '.*'],
  ['claude', join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'settings.json'), 'Read|Bash'],
]) {
  let original = '';
  let mode = 0o600;
  try {
    original = readFileSync(file, 'utf8');
    mode = statSync(file).mode & 0o777;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const config = original ? JSON.parse(original) : {};
  config.hooks ??= {};
  const hooks = config.hooks.PostToolUse ??= [];
  const command = quote(launcher) + ' _hook ' + agent;
  const hasHook = hooks.some(group => group.hooks.some(hook => hook.command === command));
  if (agent === 'codex') {
    if (!hasHook) continue;
    config.hooks.PostToolUse = hooks.map(group => ({
      ...group, hooks: group.hooks.filter(hook => hook.command !== command),
    })).filter(group => group.hooks.length > 0);
  } else {
    if (hasHook) continue;
    hooks.push({ matcher, hooks: [{ type: 'command', command, timeout: 5 }] });
  }
  mkdirSync(dirname(file), { recursive: true });
  const staged = file + '.' + randomUUID() + '.tmp';
  writeFileSync(staged, JSON.stringify(config, null, 2) + '\n', { mode, flag: 'wx' });
  renameSync(staged, file);
  if (agent === 'claude') console.log('claude: PostToolUse 已注册');
}
