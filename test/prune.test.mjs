import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const CLI = resolve('dist/cli.js');

function mkSkill(dir, name) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: test skill ${name}\nversion: 0.1.0\n---\n# ${name}\n`,
    'utf8',
  );
}

function runCli(args, env) {
  return execFileSync(process.execPath, [CLI, ...args], {
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });
}

function setupSandbox() {
  const root = mkdtempSync(join(tmpdir(), 'skillhub-prune-'));
  const home = join(root, 'home');
  const cfg = join(home, '.config', 'skillhub');
  const data = join(root, 'data');
  const ownSrc = join(root, 'own-skills');
  const agentsDir = join(home, '.agents', 'skills');
  const geminiDir = join(home, '.gemini', 'config', 'skills');
  const agyCliDir = join(home, '.gemini', 'antigravity-cli', 'skills');
  const claudeDir = join(home, '.claude', 'skills');

  for (const d of [cfg, data, ownSrc, agentsDir, geminiDir, agyCliDir, claudeDir]) {
    mkdirSync(d, { recursive: true });
  }

  // 2 个自有技能源
  const alphaSrc = join(ownSrc, 'alpha');
  const betaSrc = join(ownSrc, 'beta');
  mkSkill(alphaSrc, 'alpha');
  mkSkill(betaSrc, 'beta');

  // roots.txt 含 1 个有效根 + 1 个不存在的根；roots-third-party.txt 含 1 个不存在的根
  writeFileSync(
    join(cfg, 'roots.txt'),
    `# comment\n${ownSrc}\n${join(root, 'gone-own')}\n`,
    'utf8',
  );
  writeFileSync(
    join(cfg, 'roots-third-party.txt'),
    `${join(root, 'gone-third')}\n`,
    'utf8',
  );

  // 1) 同源重复软链：alpha 同时挂在 agents、gemini、agy-cli 指向同一 alphaSrc
  symlinkSync(alphaSrc, join(agentsDir, 'alpha'));
  symlinkSync(alphaSrc, join(geminiDir, 'alpha'));
  symlinkSync(alphaSrc, join(agyCliDir, 'alpha'));

  // 2) 实体目录优先保留：gamma 在 agents 是实体目录，gemini 是指向它的软链
  const gammaReal = join(agentsDir, 'gamma');
  mkSkill(gammaReal, 'gamma');
  symlinkSync(gammaReal, join(geminiDir, 'gamma'));

  // 3) 不同真源的同名副本：delta 在 agents 和 gemini 各自是独立目录，绝不能误删
  mkSkill(join(agentsDir, 'delta'), 'delta');
  mkSkill(join(geminiDir, 'delta'), 'delta');

  // 4) 断链软链
  symlinkSync(join(root, 'deleted-target'), join(claudeDir, 'ghost-link'));

  // 5) 已归档技能残留软链（beta 会在测试里标为 archived）
  symlinkSync(betaSrc, join(claudeDir, 'beta'));

  const env = {
    HOME: home,
    SKILLHUB_CONFIG_DIR: cfg,
    SKILLHUB_DATA_DIR: data,
  };
  return { root, home, cfg, data, ownSrc, agentsDir, geminiDir, agyCliDir, claudeDir, alphaSrc, betaSrc, env };
}

test('prune dry-run reports candidates without mutating filesystem, --apply cleans safely and is idempotent', () => {
  const sb = setupSandbox();
  try {
    // 标记 beta 为 archived，记录 alpha 为已读
    runCli(['lifecycle', 'beta', 'archived', '--note', 'test'], sb.env);
    runCli(['record-read', 'alpha', '--agent', 'test'], sb.env);

    // 1. 默认 dry-run
    const dry = JSON.parse(runCli(['prune', '--json'], sb.env));
    assert.equal(dry.mode, 'dry-run');
    assert.equal(dry.missingRoots.length, 2);
    assert.equal(dry.brokenSymlinks.length, 1);
    assert.equal(dry.brokenSymlinks[0].name, 'ghost-link');
    // alpha 在 gemini 和 agy-cli 各多 1 份，gamma 在 gemini 多 1 份 => 共 3 份重复软链
    assert.equal(dry.duplicateSymlinks.length, 3);
    assert.equal(dry.archivedSymlinks.length, 1);
    assert.equal(dry.archivedSymlinks[0].name, 'beta');
    assert.equal(dry.summary.applied, 0);
    // alpha 已读，不在 unused；gamma/delta 未读在 unused；beta 已归档不在 unused
    assert.ok(!dry.unused.some((u) => u.name === 'alpha'));
    assert.ok(dry.unused.some((u) => u.name === 'gamma'));
    // dry-run 必须不改任何文件
    assert.ok(lstatSync(join(sb.claudeDir, 'ghost-link')).isSymbolicLink());
    assert.ok(lstatSync(join(sb.geminiDir, 'alpha')).isSymbolicLink());
    assert.ok(!readFileSync(join(sb.cfg, 'roots.txt'), 'utf8').includes('[pruned'));

    // 2. --apply 真正落地
    const applied = JSON.parse(runCli(['prune', '--apply', '--json'], sb.env));
    assert.equal(applied.mode, 'apply');
    assert.equal(applied.summary.applied, applied.summary.candidates);
    assert.equal(applied.backups.length, 2);
    for (const bak of applied.backups) assert.ok(existsSync(bak));

    // roots.txt 失效行已注释，有效行保留
    const rootsAfter = readFileSync(join(sb.cfg, 'roots.txt'), 'utf8');
    assert.match(rootsAfter, /# \[pruned \d{4}-\d{2}-\d{2} missing\] .*gone-own/);
    assert.ok(rootsAfter.includes(sb.ownSrc));

    // 断链已清理
    assert.throws(() => lstatSync(join(sb.claudeDir, 'ghost-link')));

    // 同源重复软链：保留 agents/alpha 和实体 agents/gamma，清理 gemini/alpha、agy-cli/alpha、gemini/gamma
    assert.ok(lstatSync(join(sb.agentsDir, 'alpha')).isSymbolicLink());
    assert.throws(() => lstatSync(join(sb.geminiDir, 'alpha')));
    assert.throws(() => lstatSync(join(sb.agyCliDir, 'alpha')));
    assert.ok(existsSync(join(sb.agentsDir, 'gamma', 'SKILL.md')));
    assert.throws(() => lstatSync(join(sb.geminiDir, 'gamma')));

    // 不同真源的 delta 两侧都完好保留
    assert.ok(existsSync(join(sb.agentsDir, 'delta', 'SKILL.md')));
    assert.ok(existsSync(join(sb.geminiDir, 'delta', 'SKILL.md')));

    // 已归档 beta 的残留软链已清理，源仓完好
    assert.throws(() => lstatSync(join(sb.claudeDir, 'beta')));
    assert.ok(existsSync(join(sb.betaSrc, 'SKILL.md')));

    // 3. 再次运行幂等：candidates 为 0
    const second = JSON.parse(runCli(['prune', '--json'], sb.env));
    assert.equal(second.summary.candidates, 0);
  } finally {
    rmSync(sb.root, { recursive: true, force: true });
  }
});

test('prune --help and install --help print usage without writing anything', () => {
  const sb = setupSandbox();
  try {
    const pruneHelp = runCli(['prune', '--help'], sb.env);
    assert.match(pruneHelp, /usage: skillhub prune/);
    const installHelp = runCli(['install', '--help'], sb.env);
    assert.match(installHelp, /usage: skillhub install/);
    // install --help 不应把 beta 装进 agentsDir
    assert.throws(() => lstatSync(join(sb.agentsDir, 'beta')));
  } finally {
    rmSync(sb.root, { recursive: true, force: true });
  }
});
