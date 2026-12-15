# Contributing to SkillHub

Thanks for your interest in SkillHub!

## Local Development

Requirements: Git and Node.js >= 22.13.0 (recommended 24.x, built-in `node:sqlite`).

```bash
npm ci && npm --prefix web ci
npm run build:all
npm run typecheck
npm test
```

## Guidelines

- Follow `AGENTS.md` and keep personal configs (`~/.config/skillhub`) and local SQLite data out of the repository.
- Use Conventional Commits (`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`).
- Add or update tests under `test/*.test.mjs` for behavior changes.
- Ensure `npm run typecheck`, `npm run build:all`, and `npm test` pass before opening a pull request.
