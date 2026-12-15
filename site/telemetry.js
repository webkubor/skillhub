const ANALYTICS_API = 'https://api.webkubor.online/v1/analytics/events';
const FEEDBACK_API = 'https://api.webkubor.online/v1/feedback/submit';
const PROJECT_ID = 'skillhub';
const APP_VERSION = '1.3.0';

function makeId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function trackEvent(event, properties = {}) {
  try {
    if (typeof fetch !== 'function') return;
    const payload = {
      project: PROJECT_ID,
      event_id: makeId(),
      event,
      properties: {
        app_version: APP_VERSION,
        source: 'official-site',
        path: typeof location !== 'undefined' ? location.pathname : '/',
        ...properties,
      },
    };
    void fetch(ANALYTICS_API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // ignore telemetry errors
  }
}

export function initFeedbackDialog() {
  const dialog = document.getElementById('feedback-dialog');
  const form = document.getElementById('feedback-form');
  const statusEl = document.getElementById('feedback-status');
  const submitBtn = document.getElementById('feedback-submit');
  if (!dialog || !form) return;

  const openTriggers = document.querySelectorAll('[data-open-feedback]');
  openTriggers.forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      if (statusEl) statusEl.textContent = '';
      dialog.showModal();
      trackEvent('feedback_open');
    });
  });

  dialog.querySelectorAll('[data-close-feedback]').forEach((btn) => {
    btn.addEventListener('click', () => dialog.close());
  });

  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) dialog.close();
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const kind = String(fd.get('kind') || 'request');
    const title = String(fd.get('title') || '').trim();
    const body = String(fd.get('body') || '').trim();
    const contact = String(fd.get('contact') || '').trim();
    if (!title || !body) return;

    if (submitBtn) submitBtn.disabled = true;
    if (statusEl) statusEl.textContent = '正在提交…';

    try {
      const res = await fetch(FEEDBACK_API, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': makeId(),
        },
        body: JSON.stringify({
          project: PROJECT_ID,
          kind,
          app_version: APP_VERSION,
          title,
          body,
          contact: contact || undefined,
          page_url: location.href,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      const seq = data?.item?.seq;
      if (statusEl) {
        statusEl.textContent = seq ? `已提交（单号 #${seq}），感谢反馈！` : '已提交，感谢反馈！';
      }
      form.reset();
      trackEvent('feature_used', { feature: 'feedback_submit', kind });
    } catch (err) {
      if (statusEl) {
        statusEl.textContent = `提交失败：${err instanceof Error ? err.message : String(err)}`;
      }
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });
}

// Auto page view & declarative CTA click tracking across all official site pages
if (typeof document !== 'undefined') {
  trackEvent('page_view', {
    title: document.title,
    referrer: document.referrer || undefined,
  });

  document.addEventListener('click', (e) => {
    const target = e.target?.closest?.('[data-track]');
    if (!target) return;
    trackEvent('cta_click', {
      label: target.getAttribute('data-track'),
      href: target.getAttribute('href') || undefined,
    });
  });
}
