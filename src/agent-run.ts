/**
 * 从本地网页一键拉起本机 Agent（claude -p / codex exec）诊断或修复某个 Skill。
 *
 * 安全边界（AGENTS.md「网页默认只读」的唯一执行例外）：
 * - 服务只监听 127.0.0.1；Host 必须是回环地址（挡 DNS rebinding），Origin 必须与 Host 同源（挡跨站）。
 * - 每次执行要一张页面现取的一次性令牌，用过即作废、5 分钟过期。
 * - 网页只能选 agent / mode / skill：命令、参数和提示词全部由服务端按固定模板拼，不接受网页传入。
 * - 工作目录固定为该 Skill 所在 Git 仓库根（不在仓库时为 Skill 目录）。
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

export type AgentId = 'claude' | 'codex';
export type RunMode = 'diagnose' | 'fix';

export const AGENT_IDS: readonly AgentId[] = ['claude', 'codex'];
export const RUN_MODES: readonly RunMode[] = ['diagnose', 'fix'];

export interface PromptFinding {
  severity: string;
  message: string;
  suggestion: string;
}

/** 与网页「复制 AI 修复 Prompt」同一份文案，网页的复制按钮也从服务端取。 */
export function buildSkillPrompt(skill: { name: string; path: string }, findings: PromptFinding[], mode: RunMode): string {
  const base = findings.length
    ? `请帮我修复本地 Skill「${skill.name}」（路径：${skill.path}）的以下审计问题：\n${findings
        .map((f) => `- [${f.severity}] ${f.message}（建议：${f.suggestion}）`)
        .join('\n')}\n修复后请直接运行 \`skillhub validate ${dirname(skill.path)}\` 验证（不要加管道或重定向），把输出和退出码写进结论。`
    : `请审阅本地 Skill「${skill.name}」（路径：${skill.path}）的 SKILL.md，优化触发描述与边界约束，保持精简可读。`;
  if (mode === 'fix') return base;
  return `${base}\n\n本次只做诊断：不要修改任何文件，只输出问题清单、原因和建议的具体改法。`;
}

export const DIAGNOSE_DENIED_TOOLS = ['Edit', 'Write', 'NotebookEdit', 'MultiEdit', 'Bash'];

/** 修复模式无人值守，不能等人点批准：只放行只读的验收命令，其他 shell 命令照旧拦下。 */
export const FIX_ALLOWED_TOOLS = [
  'Bash(skillhub validate:*)',
  'Bash(skillhub doctor:*)',
  'Bash(skillhub eval:*)',
  'Bash(git diff:*)',
  'Bash(git status:*)',
];

/** 固定命令模板：网页无法影响 bin 和参数，只有提示词（服务端生成）作为单个 argv 传入，不经 shell。 */
export function buildCommand(agent: AgentId, mode: RunMode, prompt: string, cwd: string): { bin: AgentId; args: string[] } {
  if (agent === 'claude') {
    const args = ['-p', prompt, '--output-format', 'stream-json', '--verbose'];
    // 诊断只给读：Bash 也禁掉，否则用户 settings 里的 allow 规则会放行能写文件的 shell 命令（deny 优先于 allow）
    if (mode === 'diagnose') args.push('--permission-mode', 'default', '--disallowedTools', ...DIAGNOSE_DENIED_TOOLS);
    else args.push('--permission-mode', 'acceptEdits', '--allowedTools', ...FIX_ALLOWED_TOOLS);
    return { bin: 'claude', args };
  }
  return {
    bin: 'codex',
    args: ['exec', '--skip-git-repo-check', '--color', 'never', '-C', cwd, '--sandbox', mode === 'diagnose' ? 'read-only' : 'workspace-write', prompt],
  };
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

function hostnameOf(host: string): string {
  if (host.startsWith('[')) return host.slice(0, host.indexOf(']') + 1);
  return host.split(':')[0];
}

/** Host 必须是回环地址；Origin 若要求则必须与 Host 同源。 */
export function checkRequestOrigin(
  headers: { host?: string | null; origin?: string | null },
  requireOrigin: boolean,
): { ok: true } | { ok: false; reason: string } {
  const host = (headers.host ?? '').toLowerCase();
  if (!host || !LOOPBACK_HOSTS.has(hostnameOf(host))) return { ok: false, reason: `拒绝非本机 Host：${host || '(空)'}` };
  if (!requireOrigin) return { ok: true };
  const origin = (headers.origin ?? '').toLowerCase();
  if (origin !== `http://${host}`) return { ok: false, reason: `拒绝跨站来源：${origin || '(无 Origin)'}` };
  return { ok: true };
}

/** 一次性令牌：issue 发一张，consume 成功一次后作废；默认 5 分钟过期。 */
export class TokenStore {
  private tokens = new Map<string, number>();
  constructor(private ttlMs = 5 * 60_000, private now: () => number = Date.now) {}
  issue(): string {
    const t = this.now();
    for (const [k, exp] of this.tokens) if (exp <= t) this.tokens.delete(k);
    const token = randomBytes(24).toString('hex');
    this.tokens.set(token, t + this.ttlMs);
    return token;
  }
  consume(token: unknown): boolean {
    if (typeof token !== 'string' || !token) return false;
    const exp = this.tokens.get(token);
    this.tokens.delete(token);
    return exp !== undefined && exp > this.now();
  }
}

/** 网页启动的 serve 进程 PATH 可能很瘦（如从 .app 启动），补上常见安装目录再找。 */
function searchPath(): string {
  const home = homedir();
  const extra = [
    join(home, '.local/bin'),
    join(home, '.local/share/mise/shims'),
    join(home, '.npm-global/bin'),
    join(home, '.bun/bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ];
  return [...(process.env.PATH ?? '').split(delimiter), ...extra].filter(Boolean).join(delimiter);
}

export function resolveBin(bin: string, pathEnv = searchPath()): string | null {
  for (const dir of pathEnv.split(delimiter)) {
    const full = join(dir, bin);
    if (existsSync(full)) return full;
  }
  return null;
}

export interface AgentAvailability {
  agent: AgentId;
  installed: boolean;
  /** ok=已登录；fail=确认未登录；unknown=查不到（可能走 API Key / 网关，真跑时再判） */
  auth: 'ok' | 'fail' | 'unknown';
  detail: string;
}

export function probeAgents(): AgentAvailability[] {
  const PATH = searchPath();
  return AGENT_IDS.map((agent) => {
    const bin = resolveBin(agent, PATH);
    if (!bin) return { agent, installed: false, auth: 'fail', detail: `本机没找到 ${agent} 命令` };
    const args = agent === 'codex' ? ['login', 'status'] : ['auth', 'status'];
    const r = spawnSync(bin, args, { encoding: 'utf8', timeout: 8000, env: { ...childEnv(), PATH } });
    const text = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    if (agent === 'codex') {
      return r.status === 0
        ? { agent, installed: true, auth: 'ok', detail: text.trim().split('\n')[0] ?? '' }
        : { agent, installed: true, auth: 'fail', detail: '未登录，先在终端运行 codex login' };
    }
    if (/"loggedIn"\s*:\s*true/.test(text)) return { agent, installed: true, auth: 'ok', detail: '已登录' };
    return { agent, installed: true, auth: 'unknown', detail: '未检测到订阅登录，若用 API Key 也能跑；否则先运行 claude /login' };
  });
}

/** 去掉「本进程本身跑在 Claude Code 里」的标记，避免子 Agent 误判嵌套。 */
function childEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_')) delete env[k];
  return env;
}

export function skillWorkdir(skillPath: string): string {
  const dir = dirname(skillPath);
  const r = spawnSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', timeout: 4000 });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : dir;
}

/** claude CLI 往 stderr 打的内部诊断日志（如 `[claude-code:unrecognized_model] {...}`），对用户没有信息量。 */
export function isAgentNoise(line: string): boolean {
  return /^\[claude-code:[a-z_]+\]/.test(line.trim());
}

/** 把 claude stream-json 的一行转成人能读的文本；codex 原样输出。 */
export function renderClaudeLine(line: string): string {
  let evt: { type?: string; message?: { content?: Array<Record<string, unknown>> }; result?: string; is_error?: boolean };
  try {
    evt = JSON.parse(line);
  } catch {
    return line;
  }
  if (evt.type === 'assistant') {
    return (evt.message?.content ?? [])
      .map((c) => {
        if (c.type === 'text') return String(c.text ?? '');
        if (c.type === 'tool_use') {
          const input = (c.input ?? {}) as Record<string, unknown>;
          const hint = input.file_path ?? input.path ?? input.pattern ?? input.command ?? '';
          return `→ ${String(c.name)} ${String(hint)}`.trim();
        }
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  if (evt.type === 'result' && evt.is_error) return `✗ ${evt.result ?? 'Agent 返回错误'}`;
  return '';
}

const AUTH_HINT = /not logged in|please run .*login|invalid api key|authentication|unauthori[sz]ed|401/i;

export type AgentEvent =
  | { runId: string; type: 'start'; agent: AgentId; mode: RunMode; skill: string; cwd: string }
  | { runId: string; type: 'chunk'; text: string }
  | { runId: string; type: 'end'; code: number | null; ok: boolean; hint?: string };

export class AgentRunner {
  private current: { runId: string; child: ChildProcess; cancelled?: boolean } | null = null;
  constructor(private emit: (evt: AgentEvent) => void, private timeoutMs = 10 * 60_000) {}

  get busy(): boolean {
    return this.current !== null;
  }

  start(opts: { agent: AgentId; mode: RunMode; skill: string; prompt: string; cwd: string }): string {
    if (this.current) throw new Error('已有一个 Agent 任务在跑，等它结束或先取消');
    const PATH = searchPath();
    const binPath = resolveBin(opts.agent, PATH);
    if (!binPath) throw new Error(`本机没找到 ${opts.agent} 命令`);
    const { args } = buildCommand(opts.agent, opts.mode, opts.prompt, opts.cwd);
    const runId = randomUUID();
    const child = spawn(binPath, args, { cwd: opts.cwd, env: { ...childEnv(), PATH }, stdio: ['ignore', 'pipe', 'pipe'] });
    this.current = { runId, child };
    this.emit({ runId, type: 'start', agent: opts.agent, mode: opts.mode, skill: opts.skill, cwd: opts.cwd });

    let tail = '';
    const pump = (stream: NodeJS.ReadableStream | null, parse: boolean) => {
      let buf = '';
      stream?.setEncoding('utf8');
      stream?.on('data', (data: string) => {
        buf += data;
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';
        for (const line of lines) {
          if (isAgentNoise(line)) continue;
          const text = parse ? renderClaudeLine(line) : line;
          tail = `${tail}\n${line}`.slice(-2000);
          if (text) this.emit({ runId, type: 'chunk', text });
        }
      });
      stream?.on('end', () => {
        if (buf && !isAgentNoise(buf)) this.emit({ runId, type: 'chunk', text: parse ? renderClaudeLine(buf) : buf });
      });
    };
    pump(child.stdout, opts.agent === 'claude');
    pump(child.stderr, false);

    const timer = setTimeout(() => child.kill('SIGTERM'), this.timeoutMs);
    const finish = (code: number | null, errText?: string) => {
      clearTimeout(timer);
      if (this.current?.runId !== runId) return;
      const cancelled = this.current.cancelled === true;
      this.current = null;
      const ok = code === 0;
      let hint: string | undefined;
      if (errText) hint = errText;
      else if (cancelled) hint = '已手动停止';
      else if (!ok && AUTH_HINT.test(tail)) hint = `${opts.agent} 看起来没登录：先在终端运行 ${opts.agent === 'codex' ? 'codex login' : 'claude /login'}，或改用复制提示词`;
      else if (!ok) hint = '执行没成功，可以改用复制提示词手动跑';
      this.emit({ runId, type: 'end', code, ok, hint });
    };
    child.on('error', (err) => finish(null, `无法启动 ${opts.agent}：${err.message}`));
    child.on('close', (code) => finish(code));
    return runId;
  }

  cancel(runId: string): boolean {
    if (!this.current || this.current.runId !== runId) return false;
    this.current.cancelled = true;
    this.current.child.kill('SIGTERM');
    return true;
  }
}
