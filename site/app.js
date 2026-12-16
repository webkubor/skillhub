import { initFeedbackDialog, trackEvent } from './telemetry.js';

const shots = {
  console: {
    src: 'assets/console.png',
    alt: 'SkillHub 调用统计看板',
    width: 2160,
    height: 1410,
    cap: '统一汇总每个 Skill 的来源目录、近期调用频次、成功率与 Agent 分布。',
  },
  detail: {
    src: 'assets/skill-detail.png',
    alt: 'SkillHub 技能档案详情',
    width: 1560,
    height: 1366,
    cap: '查看单个 Skill 的来源仓库、版本记录、使用日志与诊断修复入口。',
  },
};

const img = document.getElementById('shot-img');
const cap = document.getElementById('shot-cap');

document.querySelectorAll('.tab[data-shot]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const key = btn.dataset.shot;
    const item = shots[key];
    if (!item) return;
    document.querySelectorAll('.tab[data-shot]').forEach((b) => {
      const active = b === btn;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-selected', String(active));
    });
    img.src = item.src;
    img.alt = item.alt;
    img.width = item.width;
    img.height = item.height;
    cap.textContent = item.cap;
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

initFeedbackDialog();
