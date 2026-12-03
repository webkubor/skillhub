import { readFileSync } from 'node:fs';
import type { SkillRecord } from './types.js';
import type { VisibilityStatus } from './usage.js';
import type { SkillProfile } from './profile.js';
import type { AuditReport } from './audit.js';

export interface GuildExportSkill {
  slug: string;
  name: string;
  version: string;
  license: string;
  visibility: 'org' | 'public';
  manifest: Record<string, unknown>;
  instructions: string;
}

export interface GuildExportResult {
  ok: boolean;
  exported: GuildExportSkill[];
  blocked: Array<{ skill: string; reason: string }>;
}

function slugify(name: string): string {
  const slug = name.toLowerCase().trim().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  return slug || 'skill';
}

export function buildGuildExport(
  skills: SkillRecord[],
  profiles: SkillProfile[],
  audit: AuditReport,
  visibility: 'org' | 'public' = 'public',
): GuildExportResult {
  const profileMap = new Map(profiles.map((p) => [p.name, p]));
  const errors = new Map<string, string[]>();
  for (const finding of audit.findings) {
    if (finding.severity !== 'error') continue;
    const list = errors.get(finding.skill) ?? [];
    list.push(`${finding.rule}: ${finding.message}`);
    errors.set(finding.skill, list);
  }

  const exported: GuildExportSkill[] = [];
  const blocked: Array<{ skill: string; reason: string }> = [];
  for (const skill of skills) {
    const profile = profileMap.get(skill.name);
    const vis: VisibilityStatus = profile?.visibility ?? 'closed';
    const reasons: string[] = [];
    if (vis !== 'open') reasons.push(`visibility=${vis}`);
    if (skill.publish === 'never') reasons.push('publish=never');
    if (!skill.version) reasons.push('missing version');
    if (skill.path.endsWith('.md') === false) reasons.push('SKILL.md only');
    const errorList = errors.get(skill.name) ?? [];
    reasons.push(...errorList);
    if (reasons.length) {
      blocked.push({ skill: skill.name, reason: reasons.join('; ') });
      continue;
    }
    try {
      const instructions = readFileSync(skill.path, 'utf8');
      exported.push({
        slug: slugify(skill.name),
        name: skill.name,
        version: skill.version as string,
        license: 'MIT',
        visibility,
        manifest: {
          description: skill.description,
          origin: skill.origin,
          category: skill.category,
          source: 'skillhub',
          lifecycle: profile?.lifecycle ?? 'active',
        },
        instructions,
      });
    } catch (error) {
      blocked.push({ skill: skill.name, reason: `unreadable: ${(error as Error).message}` });
    }
  }

  return { ok: blocked.length === 0, exported, blocked };
}
