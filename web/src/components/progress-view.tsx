'use client';

import { useQuery } from '@tanstack/react-query';
import { fetchProgress } from '@/lib/api';
import type { RepoProgress } from '@/lib/types';
import { Badge } from './ui/primitives';

function syncLabel(r: RepoProgress): string {
  if (r.ahead == null) return '无上游';
  if (!r.ahead && !r.behind) return '已同步';
  return `↑${r.ahead} ↓${r.behind}`;
}

function versionLabel(r: RepoProgress): string {
  if (r.skills.length === 1) return r.skills[0].version || '—';
  return `${r.skills.length} 个 skill`;
}

function Row({ r }: { r: RepoProgress }) {
  const issues = r.skills.filter((s) => s.issues.length);
  return (
    <>
      <tr className="border-b border-[var(--border)] align-top">
        <td className="px-6 py-2.5">
          <div className="font-medium text-[var(--fg)]">{r.name}</div>
          <div className="truncate font-mono text-[11px] text-[var(--fg-muted)]" title={r.repo}>{r.branch} @ {r.head}</div>
        </td>
        <td className="px-3 py-2.5 font-mono text-xs tabular-nums">{versionLabel(r)}</td>
        <td className="px-3 py-2.5 font-mono text-xs">{r.tag || '—'}</td>
        <td className="px-3 py-2.5 font-mono text-xs tabular-nums">{syncLabel(r)}</td>
        <td className="px-3 py-2.5 font-mono text-xs tabular-nums text-[var(--fg-muted)]">{r.lastUpdate}</td>
        <td className="px-3 py-2.5">
          <div className="flex flex-wrap gap-1.5">
            {r.behind ? <Badge tone="info">待快进</Badge> : null}
            {r.ahead ? <Badge tone="warn">未推送</Badge> : null}
            {r.dirty ? <Badge tone="warn">未提交 {r.dirty}</Badge> : null}
            {r.tagMismatch ? <Badge tone="warn">tag 与版本不一致</Badge> : null}
            {r.debt ? <Badge tone="danger">契约欠账 {r.debt}</Badge> : null}
            {!r.behind && !r.ahead && !r.dirty && !r.tagMismatch && !r.debt ? <Badge tone="ok">正常</Badge> : null}
          </div>
        </td>
      </tr>
      {issues.length > 0 && (
        <tr className="border-b border-[var(--border)]">
          <td colSpan={6} className="px-6 pb-2.5 pt-0 text-[11px] text-[var(--fg-muted)]">
            {issues.map((s) => (
              <div key={s.name}>
                <span className="font-mono text-[var(--fg-secondary)]">{s.name}</span>：{s.issues.join('；')}
              </div>
            ))}
          </td>
        </tr>
      )}
    </>
  );
}

export function ProgressView() {
  const { data, isLoading, error } = useQuery({ queryKey: ['progress'], queryFn: fetchProgress });
  if (isLoading) return <div className="p-6 text-xs text-[var(--fg-muted)]">正在读取各 skill 仓的状态…</div>;
  if (error || !data) return <div className="p-6 text-xs text-[var(--danger)]">读取失败：{String((error as Error)?.message ?? '无数据')}</div>;
  const own = data.repos.filter((r) => !r.thirdParty);
  const third = data.repos.filter((r) => r.thirdParty);
  const skills = own.reduce((n, r) => n + r.skills.length, 0);
  const debt = own.reduce((n, r) => n + r.debt, 0);
  const head = (
    <thead>
      <tr className="border-b border-[var(--border)] text-left text-[11px] text-[var(--fg-muted)]">
        <th className="px-6 py-2 font-medium">仓库</th>
        <th className="px-3 py-2 font-medium">版本</th>
        <th className="px-3 py-2 font-medium">最新 tag</th>
        <th className="px-3 py-2 font-medium">与上游</th>
        <th className="px-3 py-2 font-medium">最后提交</th>
        <th className="px-3 py-2 font-medium">状态</th>
      </tr>
    </thead>
  );
  return (
    <div className="overflow-x-auto">
      <div className="flex flex-wrap items-center gap-4 border-b border-[var(--border)] px-6 py-3 font-mono text-[11px] tabular-nums text-[var(--fg-muted)]">
        <span>自维护 {own.length} 仓 / {skills} 个 skill</span>
        <span>契约欠账 {debt}</span>
        <span>第三方 {third.length} 仓</span>
        {data.lastUpdate && (
          <span>
            上次同步 {data.lastUpdate.updatedAt.slice(0, 16).replace('T', ' ')}：快进 {data.lastUpdate.updated.length}、跳过 {data.lastUpdate.skipped.length}、失败 {data.lastUpdate.errors.length}
          </span>
        )}
      </div>
      <table className="w-full text-sm">
        {head}
        <tbody>{own.map((r) => <Row key={r.repo} r={r} />)}</tbody>
      </table>
      {third.length > 0 && (
        <>
          <div className="px-6 pb-1 pt-5 text-[11px] font-medium uppercase tracking-wider text-[var(--fg-muted)]">第三方（只跟上游）</div>
          <table className="w-full text-sm">
            {head}
            <tbody>{third.map((r) => <Row key={r.repo} r={r} />)}</tbody>
          </table>
        </>
      )}
    </div>
  );
}
