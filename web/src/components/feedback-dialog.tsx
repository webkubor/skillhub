'use client';

import * as DialogPrimitive from '@radix-ui/react-dialog';
import { MessageSquarePlus, X } from 'lucide-react';
import { useState } from 'react';

const FEEDBACK_API = 'https://api.webkubor.online/v1/feedback/submit';
const ANALYTICS_API = 'https://api.webkubor.online/v1/analytics/events';
const APP_VERSION = '1.2.0';

export function trackSkillHubEvent(event: string, properties: Record<string, unknown> = {}) {
  try {
    void fetch(ANALYTICS_API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        project: 'skillhub',
        event_id: crypto.randomUUID(),
        event,
        properties: { app_version: APP_VERSION, ...properties },
      }),
    }).catch(() => {});
  } catch {
    // ignore telemetry errors
  }
}

export function FeedbackDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
}) {
  const [kind, setKind] = useState<'bug' | 'request' | 'question'>('request');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [contact, setContact] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim() || !body.trim() || submitting) return;
    setSubmitting(true);
    setStatus('正在提交…');
    try {
      const res = await fetch(FEEDBACK_API, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': crypto.randomUUID(),
        },
        body: JSON.stringify({
          project: 'skillhub',
          kind,
          app_version: APP_VERSION,
          title: title.trim(),
          body: body.trim(),
          contact: contact.trim() || undefined,
          page_url: typeof window !== 'undefined' ? window.location.href : 'http://127.0.0.1:4319/',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      const seq = data?.item?.seq;
      setStatus(seq ? `已提交（单号 #${seq}），感谢反馈！` : '已提交，感谢反馈！');
      setTitle('');
      setBody('');
      trackSkillHubEvent('feature_used', { feature: 'feedback_submit', kind });
    } catch (err) {
      setStatus(`提交失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-black/55 backdrop-blur-[2px]" />
        <DialogPrimitive.Content className="fixed left-1/2 top-1/2 z-50 w-[92vw] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-xl border border-[var(--border)] bg-[var(--bg)] p-5 shadow-2xl focus:outline-none">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-[var(--fg)]">
              <MessageSquarePlus className="h-4 w-4 text-[var(--info)]" />
              <span>问题反馈与建议</span>
            </div>
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="rounded p-1 text-[var(--fg-muted)] hover:bg-[var(--surface-2)] hover:text-[var(--fg)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <form onSubmit={handleSubmit} className="space-y-3 text-xs">
            <div>
              <label className="mb-1 block text-[var(--fg-muted)]">反馈类型</label>
              <select
                value={kind}
                onChange={(e) => setKind(e.target.value as 'bug' | 'request' | 'question')}
                className="w-full rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[var(--fg)]"
              >
                <option value="bug">故障缺陷 (Bug)</option>
                <option value="request">功能建议 (Request)</option>
                <option value="question">使用咨询 (Question)</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[var(--fg-muted)]">标题</label>
              <input
                required
                maxLength={120}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="简要描述问题或建议"
                className="w-full rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[var(--fg)]"
              />
            </div>
            <div>
              <label className="mb-1 block text-[var(--fg-muted)]">详细描述</label>
              <textarea
                required
                rows={4}
                maxLength={4000}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder="复现步骤或期望效果"
                className="w-full rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[var(--fg)]"
              />
            </div>
            <div>
              <label className="mb-1 block text-[var(--fg-muted)]">联系方式（选填）</label>
              <input
                maxLength={120}
                value={contact}
                onChange={(e) => setContact(e.target.value)}
                placeholder="邮箱或称呼"
                className="w-full rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[var(--fg)]"
              />
            </div>
            {status && <p className="text-[11px] text-[var(--fg-muted)]">{status}</p>}
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => onOpenChange(false)}
                className="rounded-md border border-[var(--border)] px-3 py-1.5 text-[var(--fg-muted)] hover:bg-[var(--surface-2)]"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-md bg-[var(--fg)] px-3 py-1.5 font-medium text-[var(--bg)] disabled:opacity-50"
              >
                {submitting ? '提交中…' : '提交反馈'}
              </button>
            </div>
          </form>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
