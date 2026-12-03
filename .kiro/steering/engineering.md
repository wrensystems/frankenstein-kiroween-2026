---
inclusion: always
---

# Minimum engineering and conventions

- Write the smallest complete change. Reuse what the repo has; no new dependency for a few lines; no "for later" options.
- One TypeScript package, ESM, strict. zod schemas in `src/shared/contracts.ts` are the single source of shapes; infer types from them.
- Validate at trust boundaries: HTTP ingress, connector return, storage import.
- Server: Fastify plugins in `src/server/routes/`, paths from `ApiPaths`, habitat from the session only. SQLite via `src/server/store.ts`; schema changes are new append-only migrations.
- Client: React function components; renderers per artifact kind; no global state library.
- Scripts: `pnpm dev`, `pnpm build`, `pnpm typecheck`, `pnpm test`, `pnpm start`, `pnpm smoke:museum`.
- Comment a known limit as `shortcut: <limit>, <when to upgrade>`.
- Never write runtime data, keys or recordings into the repository. `/docs/` is internal and unpublished.
