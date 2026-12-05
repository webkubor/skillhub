import type {
  AgentRunMode,
  AgentStatusResponse,
  LifecycleStatus,
  LocalAgentId,
  OverviewResponse,
  ProgressResponse,
  SkillDiffResponse,
  SkillHistoryResponse,
  SkillSourceResponse,
  VisibilityStatus,
} from './types';

const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? '';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => res.statusText);
    throw new Error(text || `Request failed: ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export function fetchOverview(): Promise<OverviewResponse> {
  return request<OverviewResponse>('/api/overview');
}

export function fetchSkillSource(name: string): Promise<SkillSourceResponse> {
  return request<SkillSourceResponse>(`/api/skills/${encodeURIComponent(name)}/source`);
}

export function fetchSkillHistory(name: string): Promise<SkillHistoryResponse> {
  return request<SkillHistoryResponse>(`/api/skills/${encodeURIComponent(name)}/history`);
}

export function fetchSkillDiff(name: string, from: string, to?: string): Promise<SkillDiffResponse> {
  const params = new URLSearchParams({ from });
  if (to) params.set('to', to);
  return request<SkillDiffResponse>(`/api/skills/${encodeURIComponent(name)}/diff?${params.toString()}`);
}

export function updateVisibility(skill: string, status: VisibilityStatus, note = 'web toggle') {
  return request('/api/visibility', {
    method: 'POST',
    body: JSON.stringify({ skill, status, note }),
  });
}

export function updateLifecycle(skill: string, status: LifecycleStatus, note = 'web update') {
  return request('/api/lifecycle', {
    method: 'POST',
    body: JSON.stringify({ skill, status, note }),
  });
}

export function triggerRefresh() {
  return request<{ ok: boolean; count: number; refreshedAt: string }>('/api/refresh', {
    method: 'POST',
  });
}

export function fetchProgress(): Promise<ProgressResponse> {
  return request<ProgressResponse>('/api/progress');
}

export function fetchSkillPrompt(name: string, mode: AgentRunMode) {
  return request<{ name: string; mode: AgentRunMode; prompt: string; cwd: string }>(
    `/api/skills/${encodeURIComponent(name)}/prompt?mode=${mode}`,
  );
}

export function fetchAgentStatus(fresh = false): Promise<AgentStatusResponse> {
  return request<AgentStatusResponse>(`/api/agent/status${fresh ? '?fresh=1' : ''}`);
}

/** 每次执行现取一张一次性令牌，服务端用过即作废。 */
export async function startAgentRun(skill: string, agent: LocalAgentId, mode: AgentRunMode) {
  const { token } = await request<{ token: string }>('/api/agent/token');
  return request<{ ok: true; runId: string; cwd: string }>('/api/agent/run', {
    method: 'POST',
    body: JSON.stringify({ skill, agent, mode, token, confirmFix: mode === 'fix' }),
  });
}

export function cancelAgentRun(runId: string) {
  return request<{ ok: boolean }>('/api/agent/cancel', { method: 'POST', body: JSON.stringify({ runId }) });
}

/** dashboard 的 /api/events 连接把 agent 事件转成这个窗口事件，面板订阅它。 */
export const AGENT_EVENT = 'skillhub:agent';
