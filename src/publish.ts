import type { GuildExportResult } from './export.js';

export interface PublishResult {
  ok: boolean;
  endpoint: string;
  visibility: 'org' | 'public';
  total: number;
  created: number;
  exists: number;
  response: unknown;
}

export async function publishToGuild(
  exported: GuildExportResult,
  token: string,
  endpoint: string,
  visibility: 'org' | 'public' = 'public',
): Promise<PublishResult> {
  if (!token) throw new Error('缺少 GUILD_INGEST_TOKEN');
  if (!exported.exported.length) throw new Error('没有可发布的 Skill');
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ visibility, skills: exported.exported }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = await response.json().catch(() => ({ error: 'invalid JSON response' }));
  if (!response.ok) {
    throw new Error(`Agent Guild 发布失败 (${response.status}): ${JSON.stringify(body)}`);
  }
  const result = body as { ok?: boolean; results?: Array<{ status?: string }> };
  if (result.ok !== true || !Array.isArray(result.results)) {
    throw new Error(`Agent Guild 返回格式错误: ${JSON.stringify(body)}`);
  }
  return {
    ok: true,
    endpoint,
    visibility,
    total: exported.exported.length,
    created: result.results.filter((r) => r.status === 'created').length,
    exists: result.results.filter((r) => r.status === 'exists').length,
    response: body,
  };
}
