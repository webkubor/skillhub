import { initFeedbackDialog, trackEvent } from './telemetry.js';

const skills = [
  { name: 'ui-design', source: 'dev-skills · 开源', calls: 412, rate: '99.5%', detail: 'Claude Code 186 · Antigravity 144 · Codex 82' },
  { name: 'pr-contributor', source: 'dev-skills · 开源', calls: 356, rate: '98.9%', detail: 'Claude Code 164 · Codex 120 · Hermes 72' },
  { name: 'lark-doc', source: 'lark-cli · 自有', calls: 298, rate: '97.6%', detail: 'Antigravity 142 · Claude Code 98 · dsh 58' },
  { name: 'arkcli-chat', source: 'volc-ark · 第三方', calls: 214, rate: '96.3%', detail: 'Codex 110 · Claude Code 64 · Hermes 40' },
  { name: 'cloudflare', source: 'cf-skills · 第三方', calls: 189, rate: '99.1%', detail: 'Antigravity 95 · Claude Code 94' },
];

const views = {
  stats: {
    title: '调用统计（近 7 天）',
    sub: '2,840 次调用 · 98.7% 成功率',
    metrics: [
      { label: '7 天总调用', val: '2,840' },
      { label: '活跃 Skills', val: '46 / 128' },
      { label: '平均成功率', val: '98.7%' },
    ],
  },
  inventory: {
    title: '全部 Skills 盘点',
    sub: '自有开源 58 · 自有私有 24 · 第三方 46',
    metrics: [
      { label: '自有开源仓', val: '58' },
      { label: '自有私有仓', val: '24' },
      { label: '第三方 / 官方', val: '46' },
    ],
  },
  audit: {
    title: '上架前安全与口径门禁',
    sub: '上次扫描：刚刚 · 阻断 0 项，提醒 2 项',
    metrics: [
      { label: '高危拦截', val: '0' },
      { label: '待处理提醒', val: '2' },
      { label: '已通过门禁', val: '126' },
    ],
  },
};

const cliOutputs = {
  scan: {
    title: '$ skillhub scan --json',
    body: `{
  "total": 128,
  "agents": ["claude", "codex", "antigravity", "hermes", "dsh"],
  "breakdown": { "own_open": 58, "own_private": 24, "third_party": 46 },
  "symlinks_verified": 128,
  "drift_detected": 0
}`,
  },
  doctor: {
    title: '$ skillhub doctor',
    body: `[OK] 128 skills frontmatter valid
[OK] 128 symlinks point to canonical source
[WARN] lark-note: missing explicit version in metadata
[WARN] legacy-draft: 0 calls in last 90 days (candidate for archive)`,
  },
  audit: {
    title: '$ skillhub audit --json',
    body: `{
  "gate": "PASS_WITH_WARNINGS",
  "secrets_leaked": 0,
  "private_domain_refs": 0,
  "warnings": [
    { "skill": "company-paylinker", "rule": "private_repo_only", "action": "blocked_from_public_export" }
  ]
}`,
  },
  sync: {
    title: '$ skillhub sync',
    body: `Syncing personal skill manifest via git@github.com:webkubor/dev-skills.git
  + gemini-frontend-design -> 7 agent directories linked
  + ui-design              -> up to date
  + pr-contributor         -> up to date
Done in 0.42s. Zero local edits overwritten.`,
  },
};

const auditRows = [
  { name: 'company-paylinker', source: '私有仓规则隔离', col3: '仅内部', col4: '已隔离', warn: false, detail: '规则：private_repo_only · 已阻止导出到公开渠道' },
  { name: 'lark-note', source: 'frontmatter 缺版本号', col3: 'v0.0.0', col4: '建议补全', warn: true, detail: '建议：在 SKILL.md metadata 中补齐 version 字段' },
  { name: 'legacy-draft', source: '90 天零调用', col3: '0 次', col4: '建议归档', warn: true, detail: '近 90 天无任何 Agent 调用，可执行 skillhub archive' },
  { name: 'gemini-frontend-design', source: '7 端软链一致', col3: 'v1.0.0', col4: '通过', warn: false, detail: 'Claude / Codex / Gemini / Agents / DSH / Magpie / Hermes 一致' },
  { name: 'ui-design', source: '无明文密钥 / 内网域名', col3: 'v1.0.0', col4: '通过', warn: false, detail: '已通过开源上架门禁 · 无敏感信息泄露' },
];

let activeView = 'stats';
let selectedSkillIndex = 0;

function renderWorkbench() {
  const container = document.getElementById('wb-main');
  if (!container) return;
  const v = views[activeView];
  const isAudit = activeView === 'audit';
  const list = isAudit ? auditRows : skills;
  const selected = list[selectedSkillIndex] || list[0];

  const rowsHtml = isAudit
    ? auditRows.map((r, idx) => `
        <button type="button" class="wb-row ${idx === selectedSkillIndex ? 'is-selected' : ''}" data-row="${idx}">
          <span class="wb-row-name">${r.name}</span>
          <span class="wb-row-source">${r.source}</span>
          <span class="wb-row-num">${r.col3}</span>
          <span class="${r.warn ? 'wb-status-warn' : 'wb-status-ok'}">${r.col4}</span>
        </button>`).join('')
    : skills.map((s, idx) => `
        <button type="button" class="wb-row ${idx === selectedSkillIndex ? 'is-selected' : ''}" data-row="${idx}">
          <span class="wb-row-name">${s.name}</span>
          <span class="wb-row-source">${s.source}</span>
          <span class="wb-row-num">${s.calls} 次</span>
          <span class="wb-status-ok">${s.rate}</span>
        </button>`).join('');

  container.innerHTML = `
    <div class="wb-head">
      <h2>${v.title}</h2>
      <span class="wb-sub">${v.sub}</span>
    </div>
    <div class="wb-metrics">
      ${v.metrics.map((m) => `
        <div class="wb-metric">
          <div class="wb-metric-label">${m.label}</div>
          <div class="wb-metric-val">${m.val}</div>
        </div>`).join('')}
    </div>
    <div class="wb-rows">${rowsHtml}</div>
    <div class="wb-detail-bar">
      <span>当前选中：<strong>${selected.name}</strong></span>
      <span>${selected.detail}</span>
    </div>
  `;

  container.querySelectorAll('.wb-row').forEach((row) => {
    row.addEventListener('click', () => {
      selectedSkillIndex = Number(row.dataset.row) || 0;
      renderWorkbench();
      trackEvent('feature_used');
    });
  });
}

document.querySelectorAll('[data-view]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const view = btn.dataset.view;
    if (!views[view]) return;
    activeView = view;
    document.querySelectorAll('[data-view]').forEach((b) => {
      const match = b.dataset.view === view;
      b.classList.toggle('is-active', match);
      if (b.hasAttribute('aria-selected')) b.setAttribute('aria-selected', String(match));
    });
    renderWorkbench();
    trackEvent('feature_used');
  });
});

const cliTitle = document.getElementById('cli-title');
const cliOutput = document.getElementById('cli-output');

function setCli(key) {
  const item = cliOutputs[key];
  if (!item || !cliTitle || !cliOutput) return;
  cliTitle.textContent = item.title;
  cliOutput.textContent = item.body;
}

document.querySelectorAll('.cli-tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    const key = btn.dataset.cli;
    document.querySelectorAll('.cli-tab').forEach((b) => {
      const match = b === btn;
      b.classList.toggle('is-active', match);
      b.setAttribute('aria-selected', String(match));
    });
    setCli(key);
    trackEvent('feature_used');
  });
});

const copyBtn = document.getElementById('copy-install');
const cmd = document.getElementById('install-cmd');
copyBtn?.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(cmd.textContent.trim());
    copyBtn.textContent = '已复制';
    trackEvent('feature_used');
    setTimeout(() => { copyBtn.textContent = '复制命令'; }, 1800);
  } catch {
    copyBtn.textContent = '请手动复制';
  }
});

renderWorkbench();
setCli('scan');
initFeedbackDialog();
