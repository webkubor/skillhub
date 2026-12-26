(() => {
  const PAY_API = 'https://pay.museav.top';
  const btn = document.getElementById('buy-btn');
  const st = document.getElementById('buy-status');

  btn?.addEventListener('click', async () => {
    btn.disabled = true;
    btn.textContent = '正在打开安全收银台…';
    if (st) st.textContent = '';
    try {
      const ret = `${location.origin}${location.pathname}?paid=1&order={ORDER_NO}`;
      const res = await fetch(`${PAY_API}/v1/public/checkout`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          app: 'skillhub',
          sku: 'inventory_report',
          currency: 'USD',
          return_url: ret,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.checkout_url) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      location.href = data.checkout_url;
    } catch {
      btn.disabled = false;
      btn.textContent = '立即购买 · US$15 ↗';
      if (st) st.textContent = '收银台暂时未能打开，请稍后重试或发邮件至 skillhub@museav.top。';
    }
  });

  const orderNo = new URLSearchParams(location.search).get('order');
  const panel = document.getElementById('order');
  if (!orderNo || !panel) return;
  const el = (id) => document.getElementById(id);
  const show = (title, text, { download = false, help = false } = {}) => {
    el('order-title').textContent = title;
    el('order-text').textContent = text;
    el('order-download').hidden = !download;
    el('order-help').hidden = !help;
  };
  panel.hidden = false;
  if (!/^PAY_[a-z0-9]+_[a-z0-9]+$/i.test(orderNo)) {
    el('order-no').parentElement.hidden = true;
    show('订单号不对', '请从付款完成后的页面重新打开，或联系客服。', { help: true });
    return;
  }
  const orderApi = `${PAY_API}/v1/public/orders/${encodeURIComponent(orderNo)}`;
  el('order-no').textContent = orderNo;
  el('order-download').href = `${orderApi}/download`;
  el('order-help').href = `mailto:skillhub@museav.top?subject=${encodeURIComponent(`SkillHub 订单 ${orderNo}`)}`;
  const copy = el('order-copy');
  copy.hidden = false;
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(orderNo);
      copy.textContent = '已复制';
    } catch {
      copy.textContent = '请手动复制';
    }
  });
  document.querySelector('.hero').hidden = true;

  const check = async (attempt) => {
    let status = '';
    try {
      const r = await fetch(orderApi, { cache: 'no-store', signal: AbortSignal.timeout(12000) });
      const d = await r.json();
      if (r.status === 404 || (r.ok && d.sku_code !== 'inventory_report')) status = 'missing';
      else if (r.ok) status = d.status;
    } catch { /* 网络失败按未确认处理，继续重试 */ }
    if (status === 'paid') {
      show('付款成功', '下载后请在电脑上打开。订单号也请保存好，退款或找回文件时要用。', { download: true });
    } else if (status === 'refunded') {
      show('这笔订单已退款', '下载已关闭。有疑问可以联系客服。', { help: true });
    } else if (status === 'missing') {
      show('没有找到这笔订单', '请核对付款邮件里的订单号，或联系客服。', { help: true });
    } else if (['partially_refunded', 'disputed', 'failed', 'expired'].includes(status)) {
      show('这笔订单不能下载', '如果已经扣款，请不要重复付款，联系客服处理。', { help: true });
    } else if (attempt < 8) {
      show('正在确认付款', '通常几秒就好，请不要重复付款。');
      setTimeout(() => check(attempt + 1), 4000);
    } else {
      show('还没收到付款确认', '如果已经扣款，请稍后刷新，不要重复付款。', { help: true });
    }
  };
  show('正在确认付款', '通常几秒就好，请不要重复付款。');
  void check(0);
})();
