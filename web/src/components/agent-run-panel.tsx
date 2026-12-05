'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Play, Square, Stethoscope, Wrench } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { AGENT_EVENT, cancelAgentRun, fetchAgentStatus, fetchSkillPrompt, startAgentRun } from '@/lib/api';
import type { AgentRunEvent, AgentRunMode, LocalAgentId } from '@/lib/types';
import { cn } from '@/lib/utils';
import { Button } from './ui/primitives';

const AGENT_LABEL: Record<LocalAgentId, string> = { claude: 'Claude Code', codex: 'Codex' };

type RunState = {
  runId: string | null;
  mode: AgentRunMode;
  status: 'starting' | 'running' | 'done' | 'failed';
  lines: string[];
  cwd?: string;
  hint?: string;
};

/**
 * 一键让本机 Claude Code / Codex 诊断或修复某个 Skill。
 * 命令与提示词由服务端按固定模板生成，这里只选 agent 和模式；输出经 /api/events 流回。
 */
export function AgentRunPanel({ skill, compact = false }: { skill: string; compact?: boolean }) {
  const queryClient = useQueryClient();
  const { data: status, isLoading } = useQuery({ queryKey: ['agent-status'], queryFn: () => fetchAgentStatus() });
  const { data: promptData } = useQuery({
    queryKey: ['skill-prompt', skill, 'fix'],
    queryFn: () => fetchSkillPrompt(skill, 'fix'),
  });
  const usable = (status?.agents ?? []).filter((a) => a.installed && a.auth !== 'fail');
  const [agent, setAgent] = useState<LocalAgentId | null>(null);
  const [run, setRun] = useState<RunState | null>(null);
  const [copied, setCopied] = useState(false);
  const runIdRef = useRef<string | null>(null);
  const pendingRef = useRef(false);
  const skillRef = useRef(skill);
  skillRef.current = skill;
  const outRef = useRef<HTMLPreElement>(null);

  const chosen = agent && usable.some((a) => a.agent === agent) ? agent : usable[0]?.agent ?? null;

  useEffect(() => {
    setRun(null);
    runIdRef.current = null;
  }, [skill]);

  useEffect(() => {
    const onEvent = (e: Event) => {
      const evt = (e as CustomEvent<AgentRunEvent>).detail;
      if (!evt) return;
      // SSE 的 start 可能比 POST 响应先到：本面板正在等的那个 skill 的 start 直接认领
      if (evt.type === 'start' && pendingRef.current && evt.skill === skillRef.current) {
        runIdRef.current = evt.runId;
        pendingRef.current = false;
      }
      if (evt.runId !== runIdRef.current) return;
      setRun((prev) => {
        if (!prev) return prev;
        if (evt.type === 'start') return { ...prev, status: 'running', cwd: evt.cwd };
        if (evt.type === 'chunk') return { ...prev, lines: [...prev.lines, evt.text].slice(-400) };
        return { ...prev, status: evt.ok ? 'done' : 'failed', hint: evt.hint };
      });
      if (evt.type === 'end') {
        // 跑完重新读一遍文件：修复改过的 SKILL.md、历史和 diff 预览要跟上
        for (const key of ['skill-source', 'skill-history', 'skill-diff']) {
          void queryClient.invalidateQueries({ queryKey: [key, skillRef.current] });
        }
      }
    };
    window.addEventListener(AGENT_EVENT, onEvent);
    return () => window.removeEventListener(AGENT_EVENT, onEvent);
  }, [queryClient]);

  useEffect(() => {
    outRef.current?.scrollTo({ top: outRef.current.scrollHeight });
  }, [run?.lines.length]);

  const running = run?.status === 'starting' || run?.status === 'running';

  const launch = async (mode: AgentRunMode) => {
    if (!chosen) return;
    if (
      mode === 'fix' &&
      !window.confirm(`让 ${AGENT_LABEL[chosen]} 直接修改「${skill}」所在仓库的文件？\n改动不会自动提交，跑完请自己看 git diff。`)
    ) {
      return;
    }
    setRun({ runId: null, mode, status: 'starting', lines: [] });
    runIdRef.current = null;
    pendingRef.current = true;
    try {
      const res = await startAgentRun(skill, chosen, mode);
      runIdRef.current = res.runId;
      pendingRef.current = false;
      setRun((prev) => (prev ? { ...prev, runId: res.runId, cwd: res.cwd } : prev));
    } catch (err) {
      let msg = (err as Error).message;
      try {
        msg = (JSON.parse(msg) as { error?: string }).error ?? msg;
      } catch {
        // plain text error
      }
      pendingRef.current = false;
      setRun({ runId: null, mode, status: 'failed', lines: [], hint: msg });
    }
  };

  const copyPrompt = async () => {
    if (!promptData?.prompt) return;
    try {
      await navigator.clipboard.writeText(promptData.prompt);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  const copyButton = (
    <Button variant="subtle" size="sm" onClick={copyPrompt} disabled={!promptData}>
      {copied ? <Check className="h-3 w-3 text-[var(--ok)]" /> : <Copy className="h-3 w-3" />}
      <span>{copied ? '已复制提示词' : '复制提示词'}</span>
    </Button>
  );

  if (isLoading) return <div className="text-xs text-[var(--fg-muted)]">正在检测本机 Agent…</div>;

  if (!usable.length) {
    const reasons = (status?.agents ?? []).map((a) => `${AGENT_LABEL[a.agent]}：${a.detail}`).join('；');
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="text-[var(--fg-muted)]">本机没有可用的 Claude Code / Codex（{reasons}），先复制提示词手动跑。</span>
        {copyButton}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {usable.length > 1 && (
          <div className="inline-flex rounded-lg border border-[var(--border)] p-0.5" role="radiogroup" aria-label="选择本机 Agent">
            {usable.map((a) => (
              <button
                key={a.agent}
                type="button"
                role="radio"
                aria-checked={chosen === a.agent}
                disabled={running}
                onClick={() => setAgent(a.agent)}
                className={cn(
                  'h-6 rounded-md px-2 text-[11px] font-medium transition-colors cursor-pointer',
                  chosen === a.agent ? 'bg-[var(--surface-2)] text-[var(--fg)]' : 'text-[var(--fg-muted)] hover:text-[var(--fg)]',
                )}
              >
                {AGENT_LABEL[a.agent]}
              </button>
            ))}
          </div>
        )}
        {usable.length === 1 && <span className="text-[11px] text-[var(--fg-muted)]">{AGENT_LABEL[usable[0].agent]}</span>}
        <Button variant="default" size="sm" onClick={() => launch('diagnose')} disabled={running}>
          {running && run?.mode === 'diagnose' ? <Play className="h-3 w-3 animate-pulse" /> : <Stethoscope className="h-3 w-3" />}
          <span>{compact ? '让 Agent 诊断' : '让本机 Agent 诊断'}</span>
        </Button>
        <Button variant="subtle" size="sm" onClick={() => launch('fix')} disabled={running}>
          <Wrench className="h-3 w-3" />
          <span>让 Agent 修复…</span>
        </Button>
        {running && run?.runId && (
          <Button variant="ghost" size="sm" onClick={() => void cancelAgentRun(run.runId!)}>
            <Square className="h-3 w-3" />
            <span>停止</span>
          </Button>
        )}
        {!compact && copyButton}
      </div>

      {run && (
        <div className="overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--bg)]">
          <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] px-3 py-1.5 text-[11px] text-[var(--fg-muted)]">
            <span>
              {run.mode === 'fix' ? '修复' : '诊断'} ·{' '}
              {run.status === 'starting' ? '启动中' : run.status === 'running' ? '运行中' : run.status === 'done' ? '已结束' : '没跑成'}
            </span>
            {run.cwd && <code className="truncate font-mono">{run.cwd}</code>}
          </div>
          {run.lines.length > 0 && (
            <pre
              ref={outRef}
              className="max-h-72 overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-[11.5px] leading-relaxed text-[var(--fg-secondary)]"
            >
              {run.lines.join('\n')}
            </pre>
          )}
          {run.status === 'failed' && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs text-[var(--danger)]">
              <span>{run.hint ?? '执行没成功'}</span>
              {copyButton}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
