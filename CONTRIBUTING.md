# Contributing to YARC Work

## Prerequisites

- Node.js `>= 22.12.0` (24 recommended), pnpm `12.16.1` (`corepack enable`), Git (SSH signing required).

## Workflow

```bash
pnpm install      # Dependencies + Electron binary
pnpm dev          # Dev mode (isolated dev profile)
pnpm typecheck    # Strict TypeScript check
pnpm test         # Unit tests (test/unit/**/*.test.ts)
pnpm build        # Production build into out/
pnpm test:e2e     # Build + Playwright Electron suite
```

## Conventions

- Process/tier boundaries, IPC/script rules, `src/shared/` strip-types compatibility, and E2E guardrails: enforced by `test/unit/architecture.test.ts` ([docs/architecture.md](docs/architecture.md)).
- Design tokens: enforced by `test/unit/design-tokens.test.ts` ([docs/design.md](docs/design.md)).
- Test rules: [docs/testing.md](docs/testing.md).

## PR Checklist

- [ ] `pnpm typecheck`, `pnpm test`, `pnpm build`, affected `pnpm test:e2e` pass
- [ ] No hardcoded local paths, usernames, API keys, or tokens
- [ ] No raw secrets sent over IPC to renderers
- [ ] Concise user-facing `## What's New` section (`none` if internal)
- [ ] Docs updated for user-facing changes
