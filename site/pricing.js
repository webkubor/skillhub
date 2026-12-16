(() => {
  const PAY_API = 'https://pay.museav.top';
  const btn = document.getElementById('buy-btn');
  const st = document.getElementById('buy-status');
  const banner = document.getElementById('order-banner');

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

  const q = new URLSearchParams(location.search);
  const orderNo = q.get('order');
  if (q.get('paid') === '1' && orderNo && banner) {
    banner.hidden = false;
    const check = async (retry) => {
      try {
        const r = await fetch(`${PAY_API}/v1/public/orders/${encodeURIComponent(orderNo)}`);
        const d = await r.json().catch(() => ({}));
        if (d.status === 'paid') {
          banner.textContent = `✅ 付款已确认（订单号 ${orderNo}）。我们将在 1 个工作日内把中文离线 HTML 文件发送至你的订单邮箱。`;
          return;
        }
        banner.textContent = `订单 ${orderNo} 已提交，当前状态：${d.status || '处理中'}。若已完成付款，稍后刷新或凭订单号联系 skillhub@museav.top。`;
        if (retry) setTimeout(() => check(false), 3000);
      } catch {
        banner.textContent = `订单 ${orderNo} 已返回。若已完成付款，我们将在 1 个工作日内发送至你的订单邮箱；有问题可联系 skillhub@museav.top。`;
      }
    };
    void check(true);
  }
})();
