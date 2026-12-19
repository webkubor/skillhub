'use client';

import * as DialogPrimitive from '@radix-ui/react-dialog';
import { MessageSquarePlus, X } from 'lucide-react';
import { useState } from 'react';

const FEEDBACK_API = 'https://api.webkubor.online/v1/feedback/submit';
const ANALYTICS_API = 'https://api.webkubor.online/v1/analytics/events';
const APP_VERSION = '1.3.0';

export function trackSkillHubEvent(event: 'app_open' | 'page_view' | 'feature_used') {
  try {
    void fetch(ANALYTICS_API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        project: 'skillhub',
        event_id: crypto.randomUUID(),
        event,
        properties: {},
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
  const [images, setImages] = useState<string[]>([]);
  const [traceId, setTraceId] = useState(() => `SK-${Math.random().toString(36).slice(2, 8).toUpperCase()}`);
  const [status, setStatus] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  function readImageFiles(files: FileList | File[]) {
    for (const file of Array.from(files).slice(0, 4 - images.length)) {
      if (!file.type.startsWith('image/')) continue;
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          setImages((prev) => [...prev, reader.result as string].slice(0, 4));
        }
      };
      reader.readAsDataURL(file);
    }
  }

  function handlePaste(e: React.ClipboardEvent) {
    const imgs = Array.from(e.clipboardData?.items || [])
      .filter((i) => i.type.startsWith('image/'))
      .map((i) => i.getAsFile())
      .filter((f): f is File => Boolean(f));
    if (imgs.length) readImageFiles(imgs);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim() || !body.trim() || submitting) return;
    setSubmitting(true);
    setStatus('正在提交…');
    try {
      const envInfo = [
        `Trace ID: ${traceId}`,
        `版本: ${APP_VERSION}`,
        `环境: ${navigator.platform || 'unknown'} / ${navigator.language || ''}`,
        `窗口: ${window.innerWidth}x${window.innerHeight}`,
      ].join('\n');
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
          title: `[${traceId}] ${title.trim()}`.slice(0, 200),
          body: `${body.trim()}\n\n--- 环境诊断 ---\n${envInfo}`,
          contact: contact.trim() || undefined,
          ...(images.length > 0 ? { images } : {}),
          page_url: typeof window !== 'undefined' ? window.location.href : 'http://127.0.0.1:4319/',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      const seq = data?.item?.seq;
      setStatus(seq ? `已提交（${traceId} · 单号 #${seq}），感谢反馈！` : `已提交（${traceId}），感谢反馈！`);
      setTitle('');
      setBody('');
      setImages([]);
      setTraceId(`SK-${Math.random().toString(36).slice(2, 8).toUpperCase()}`);
      trackSkillHubEvent('feature_used');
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
        <DialogPrimitive.Content onPaste={handlePaste} className="fixed left-1/2 top-1/2 z-50 w-[92vw] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-xl border border-[var(--border)] bg-[var(--bg)] p-5 shadow-2xl focus:outline-none">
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
            <div>
              <label className="mb-1 block text-[var(--fg-muted)]">附带截图（支持 Ctrl/Cmd+V 粘贴，最多 4 张）</label>
              <input
                type="file"
                accept="image/*"
                multiple
                onChange={(e) => e.target.files && readImageFiles(e.target.files)}
                className="w-full text-[11px] text-[var(--fg-muted)]"
              />
              {images.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-2">
                  {images.map((img, i) => (
                    <img key={i} src={img} alt="截图预览" className="h-10 rounded border border-[var(--border)]" />
                  ))}
                </div>
              )}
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
