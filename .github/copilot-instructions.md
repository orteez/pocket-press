# PocketPress — GitHub Copilot Instructions

Read [AGENTS.md](../AGENTS.md) in full before making any changes. It is the canonical instruction set shared by all AI coding agents in this repository.

## Non-negotiable rules (quick summary)

- **AI never overwrites:** AI output is added as variants only; the `rev` stale guard drops or flags late results. Max 5 variants per block (`MAX_VARIANTS`); writer text is never dropped.
- **Stores:** every store has an in-memory and a Postgres (`*Pg.ts`) implementation that pass the same tests (`apps/api/test/layers.ts`, `TEST_DATABASE_URL`).
- **Contract first:** the API contract is `packages/schema/src/api.ts` (Effect 4 `HttpApi`). Use the Effect 4 API (`Schema.Literals([...])`, `Result`), not v3.
- **TypeScript:** strict, erasable syntax only in `apps/api`, relative imports end in `.ts`, import packages by name, double quotes and no semicolons.
- **Publishing:** render only from immutable revisions; public pages have no JS and a strict CSP.
- **Required verification:** `pnpm test:all` (typecheck, Vitest, Playwright); `pnpm perf` when touching editor, list, sync or bundle size. Record new decisions in `docs/decisions.md`.
