/**
 * skillhub debt：Skill 版本治理欠账（只算自己维护的，第三方开源豁免）。
 *
 * 2026-12-04 从 CortexOS cmd/skill_debt.go 迁入（skillhub#7）。
 *
 * 口径：欠账 = 自己维护（origin 为 private/managed）却没写 version 的 Skill；
 * 第三方（opensource:*）版本跟上游走，不欠账——收编等于替别人管版本。
 * origin 脏值单列 unknown，既不并入自有也不并入第三方；脏值且无 version 仍计欠账，
 * 否则静默归到第三方会把真欠账藏起来。
 */
import { originKind } from './contract.js';

export interface DebtSkill {
  name: string;
  version: string | null;
  origin: string;
  path?: string;
}

export interface VersionAudit {
  total: number;
  own: number;
  third_party: number;
  unknown: number;
  /** 所有有 version 的（不分来源） */
  with_version: number;
  /** 自己维护且有 version 的 */
  own_with_version: number;
  debt_count: number;
  debt: string[];
  /** 第三方且本机没 version（豁免） */
  third_party_without_version: number;
  /** 只在 Agent 运行时目录里、不属于任何登记根的 skill（工具自带/手放副本），不算欠账 */
  unregistered: string[];
}

/**
 * 纯函数，便于夹具测试。originOf 用于覆盖来源（对应 CS 的 origin 侧车）；
 * 不给或返回空串时用 SKILL.md 里的 origin，再空按 private。
 */
export function auditSkillVersions(skills: DebtSkill[], originOf?: (s: DebtSkill) => string | undefined, rootClass?: (s: DebtSkill) => 'own' | 'third' | 'none'): VersionAudit {
  const a: VersionAudit = {
    total: 0, own: 0, third_party: 0, unknown: 0, with_version: 0, own_with_version: 0,
    debt_count: 0, debt: [], third_party_without_version: 0, unregistered: [],
  };
  for (const s of skills) {
    a.total += 1;
    const cls = rootClass?.(s) ?? 'own';
    if (cls === 'none') { a.unregistered.push(s.name); continue; }
    const origin = cls === 'third' && originKind(s.origin) === 'private' ? 'opensource:vendor/registered' : originOf?.(s) || s.origin || 'private';
    const kind = originKind(origin);
    const own = kind === 'private' || kind === 'managed';
    if (own) a.own += 1;
    else if (kind === 'opensource') a.third_party += 1;
    else a.unknown += 1;
    if (s.version) {
      a.with_version += 1;
      if (own) a.own_with_version += 1;
      continue;
    }
    if (kind === 'opensource') {
      a.third_party_without_version += 1;
      continue;
    }
    a.debt_count += 1;
    a.debt.push(s.name);
  }
  a.debt.sort();
  a.unregistered.sort();
  return a;
}

/** 与 `cs skill debt --json` 同键名（with_version 取自有口径）。 */
export function debtJSON(a: VersionAudit): Record<string, unknown> {
  return {
    total: a.total,
    own: a.own,
    third_party: a.third_party,
    unknown_origin: a.unknown,
    with_version: a.own_with_version,
    debt_count: a.debt_count,
    debt: a.debt,
    third_party_exempt: a.third_party_without_version,
    unregistered: a.unregistered,
  };
}

export function renderDebt(a: VersionAudit): string {
  const out: string[] = [
    '',
    `📋 skill 版本治理（${a.total} 个 skill）`,
    `   自己维护 ${a.own}（其中 ${a.own_with_version} 个有 version，欠账 ${a.debt_count}）`,
    `   第三方开源 ${a.third_party}（豁免，版本跟上游走；其中 ${a.third_party_without_version} 个本机没 version）`,
  ];
  if (a.unregistered.length) out.push(`   运行时目录里未登记根的 ${a.unregistered.length} 个（工具自带或手放的副本，不算版本欠账；自己写的请把所在仓登记进 ~/.config/skillhub/roots.txt）`);
  if (a.unknown > 0) out.push(`   ⚠️ origin 值非法 ${a.unknown} 个（不计入任何一类，在 SKILL.md 修正 origin）`);
  out.push('');
  if (a.debt_count === 0) {
    out.push('✅ 没有版本欠账（自己维护的 skill 都有 version）');
  } else {
    out.push(`🔧 真欠账 ${a.debt_count} 个（补版本：skillhub bump <name> --initial 1.0.0 --write）：`);
    for (const name of a.debt) out.push(`   - ${name}`);
  }
  return `${out.join('\n')}\n`;
}
