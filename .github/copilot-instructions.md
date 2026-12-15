# SkillHub Copilot & Coding Agent Instructions

- Read `AGENTS.md` and `docs/adr-001-tech-stack.md` before making architectural changes.
- Keep SkillHub local-first: skill files stay in their source Git repos; telemetry stays in local SQLite (`node:sqlite`); personal configs live under `~/.config/skillhub` and are never committed to this public repo.
- Every CLI command that outputs structured data must support `--json` with stable exit codes (`1` on blocking `doctor` / `audit` findings).
- Never embed secrets, personal paths, or internal company trace terms in source code or tests.
- Run `npm run typecheck`, `npm run build:all`, and `npm test` before committing changes.
