import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildCommand, buildSkillPrompt, checkRequestOrigin, FIX_ALLOWED_TOOLS, isAgentNoise, renderClaudeLine, TokenStore } from '../dist/agent-run.js';
import { createApp } from '../dist/web.js';
import { UsageStore } from '../dist/usage.js';

test('来源校验：Host 必须是回环地址，Origin 必须与 Host 同源', () => {
  assert.equal(checkRequestOrigin({ host: '127.0.0.1:4319', origin: 'http://127.0.0.1:4319' }, true).ok, true);
  assert.equal(checkRequestOrigin({ host: 'localhost:4319', origin: 'http://localhost:4319' }, true).ok, true);
  assert.equal(checkRequestOrigin({ host: '[::1]:4319', origin: 'http://[::1]:4319' }, true).ok, true);
  // 跨站页面
  assert.equal(checkRequestOrigin({ host: '127.0.0.1:4319', origin: 'https://evil.example' }, true).ok, false);
  // 同为本机但端口不同（别的本地网页）
  assert.equal(checkRequestOrigin({ host: '127.0.0.1:4319', origin: 'http://127.0.0.1:3000' }, true).ok, false);
  // 没有 Origin 的写请求一律拒
  assert.equal(checkRequestOrigin({ host: '127.0.0.1:4319', origin: null }, true).ok, false);
  // DNS rebinding：攻击者域名解析到 127.0.0.1，Host 不是回环名
  assert.equal(checkRequestOrigin({ host: 'evil.example:4319', origin: 'http://evil.example:4319' }, true).ok, false);
  assert.equal(checkRequestOrigin({ host: 'evil.example:4319' }, false).ok, false);
  assert.equal(checkRequestOrigin({ host: '127.0.0.1.evil.example' }, false).ok, false);
  assert.equal(checkRequestOrigin({ host: '' }, false).ok, false);
});

test('一次性令牌：用一次作废、过期作废、伪造无效', () => {
  let now = 1_000;
  const store = new TokenStore(60_000, () => now);
  const t = store.issue();
  assert.match(t, /^[0-9a-f]{48}$/);
  assert.equal(store.consume(t), true);
  assert.equal(store.consume(t), false, '第二次使用必须失败');
  const t2 = store.issue();
  now += 60_001;
  assert.equal(store.consume(t2), false, '过期令牌必须失败');
  assert.equal(store.consume('deadbeef'), false);
  assert.equal(store.consume(undefined), false);
  assert.equal(store.consume(''), false);
});

test('命令白名单：只有两种 agent 的固定模板，诊断只读、修复才放开写', () => {
  const prompt = '诊断 demo; rm -rf / $(whoami)';
  const cd = buildCommand('claude', 'diagnose', prompt, '/repo');
  assert.equal(cd.bin, 'claude');
  assert.deepEqual(cd.args.slice(0, 2), ['-p', prompt], '提示词是单个 argv，不经 shell');
  assert.ok(cd.args.includes('--disallowedTools'));
  assert.ok(cd.args.includes('Edit') && cd.args.includes('Write') && cd.args.includes('Bash'), '诊断连 Bash 也禁');
  assert.ok(!cd.args.includes('acceptEdits'));
  assert.ok(!cd.args.some((a) => /bypass|dangerously/i.test(a)));

  const cf = buildCommand('claude', 'fix', prompt, '/repo');
  assert.ok(cf.args.includes('acceptEdits'));
  assert.ok(!cf.args.some((a) => /bypass|dangerously/i.test(a)));
  // 修复模式只额外放行只读验收命令，不放行任意 shell
  for (const t of FIX_ALLOWED_TOOLS) assert.ok(cf.args.includes(t));
  assert.ok(FIX_ALLOWED_TOOLS.every((t) => /^Bash\((skillhub (validate|doctor|eval)|git (diff|status)):\*\)$/.test(t)));
  assert.ok(!cf.args.includes('Bash'));
  assert.ok(!cd.args.includes('--allowedTools'));

  const xd = buildCommand('codex', 'diagnose', prompt, '/repo');
  assert.equal(xd.bin, 'codex');
  assert.equal(xd.args[0], 'exec');
  assert.equal(xd.args[xd.args.indexOf('--sandbox') + 1], 'read-only');
  assert.equal(xd.args[xd.args.indexOf('-C') + 1], '/repo');
  assert.equal(xd.args.at(-1), prompt);

  const xf = buildCommand('codex', 'fix', prompt, '/repo');
  assert.equal(xf.args[xf.args.indexOf('--sandbox') + 1], 'workspace-write');
  assert.ok(!xf.args.some((a) => /bypass|dangerously|full-access/i.test(a)));
});

test('提示词：诊断模式追加不改文件约束，修复模式与复制版一致', () => {
  const skill = { name: 'demo', path: '/x/demo/SKILL.md' };
  const findings = [{ severity: 'warn', message: '缺版本号', suggestion: '补 version' }];
  const fix = buildSkillPrompt(skill, findings, 'fix');
  assert.match(fix, /修复本地 Skill「demo」/);
  assert.match(fix, /缺版本号/);
  assert.doesNotMatch(fix, /只做诊断/);
  assert.match(fix, /skillhub validate \/x\/demo`/);
  assert.match(buildSkillPrompt(skill, findings, 'diagnose'), /只做诊断：不要修改任何文件/);
});

test('claude stream-json 渲染：文本、工具调用、错误结果', () => {
  assert.equal(
    renderClaudeLine(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: '发现 2 个问题' }] } })),
    '发现 2 个问题',
  );
  assert.equal(
    renderClaudeLine(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: '/a/SKILL.md' } }] } })),
    '→ Read /a/SKILL.md',
  );
  assert.equal(renderClaudeLine(JSON.stringify({ type: 'system', subtype: 'init' })), '');
  assert.match(renderClaudeLine(JSON.stringify({ type: 'result', is_error: true, result: 'Not logged in' })), /Not logged in/);
  assert.equal(renderClaudeLine('plain text'), 'plain text');
});

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'skillhub-agent-test-'));
  const skillDir = join(dir, 'skills', 'demo-skill');
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(join(skillDir, 'SKILL.md'), '---\nname: demo-skill\ndescription: demo\nversion: 1.0.0\n---\n# Demo\n', 'utf8');
  return { dir, roots: [join(dir, 'skills')], store: new UsageStore(join(dir, 'usage.sqlite')) };
}

const SAME = { host: '127.0.0.1:4319', origin: 'http://127.0.0.1:4319', 'content-type': 'application/json' };

test('执行接口：跨站、无令牌、重放令牌、未确认修复、非白名单 agent 都被拒', async () => {
  const { dir, roots, store } = fixture();
  try {
    const app = await createApp(roots, store);
    const tokenOf = async (headers = SAME) => (await (await app.request('/api/agent/token', { headers })).json()).token;

    // 非回环 Host 拿不到令牌
    assert.equal((await app.request('/api/agent/token', { headers: { host: 'evil.example:4319' } })).status, 403);

    // 跨站 Origin
    let res = await app.request('/api/agent/run', {
      method: 'POST',
      headers: { ...SAME, origin: 'https://evil.example' },
      body: JSON.stringify({ agent: 'claude', mode: 'diagnose', skill: 'demo-skill', token: await tokenOf() }),
    });
    assert.equal(res.status, 403);

    // 伪造令牌
    res = await app.request('/api/agent/run', {
      method: 'POST',
      headers: SAME,
      body: JSON.stringify({ agent: 'claude', mode: 'diagnose', skill: 'demo-skill', token: 'forged' }),
    });
    assert.equal(res.status, 403);

    // 非白名单 agent / 任意命令字段
    res = await app.request('/api/agent/run', {
      method: 'POST',
      headers: SAME,
      body: JSON.stringify({ agent: 'bash', mode: 'diagnose', skill: 'demo-skill', token: await tokenOf(), command: 'rm -rf /' }),
    });
    assert.equal(res.status, 400);

    // 修复没显式确认；令牌已被消耗，同一张再用也失败
    const t = await tokenOf();
    res = await app.request('/api/agent/run', {
      method: 'POST',
      headers: SAME,
      body: JSON.stringify({ agent: 'codex', mode: 'fix', skill: 'demo-skill', token: t }),
    });
    assert.equal(res.status, 400);
    res = await app.request('/api/agent/run', {
      method: 'POST',
      headers: SAME,
      body: JSON.stringify({ agent: 'codex', mode: 'fix', skill: 'demo-skill', token: t, confirmFix: true }),
    });
    assert.equal(res.status, 403, '令牌只能用一次');

    // 未知 skill
    res = await app.request('/api/agent/run', {
      method: 'POST',
      headers: SAME,
      body: JSON.stringify({ agent: 'claude', mode: 'diagnose', skill: 'nope', token: await tokenOf() }),
    });
    assert.equal(res.status, 404);

    // 取消接口同样要同源
    res = await app.request('/api/agent/cancel', { method: 'POST', headers: { ...SAME, origin: 'https://evil.example' }, body: '{}' });
    assert.equal(res.status, 403);

    // 复制用的提示词由服务端生成
    const p = await (await app.request('/api/skills/demo-skill/prompt?mode=diagnose')).json();
    assert.match(p.prompt, /demo-skill/);
    assert.match(p.prompt, /只做诊断/);
  } finally {
    store.close?.();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('过滤 claude CLI 的内部诊断日志', () => {
  assert.ok(isAgentNoise('[claude-code:unrecognized_model] {"model":"x"}'));
  assert.ok(!isAgentNoise('→ Edit /a/SKILL.md'));
  assert.ok(!isAgentNoise('[warn] 缺版本号'));
});
