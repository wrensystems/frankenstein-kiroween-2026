---
inclusion: always
---

# Contracts and file ownership

All shapes that cross the wire, an organ boundary or the store live in `src/shared/contracts.ts` (zod schema + inferred type). Validate at HTTP ingress, at organ return and at storage import. Do not edit it outside the foundation package: ask for a contract change instead.

## Extend by adding files, never by editing shared ones

| To add | Create | Default export | Found by |
| --- | --- | --- | --- |
| An organ capability | `src/server/organs/<name>/index.ts` | an `Organ` (`src/shared/contracts.ts`) | `import.meta.glob` in `src/server/registry.ts` |
| HTTP routes | `src/server/routes/<name>.ts` | a `FastifyPluginAsync`; paths start with `/api/` | `import.meta.glob` in `src/server/app.ts` |
| An artifact renderer | `src/client/artifacts/<kind>/index.tsx` | an `ArtifactRenderer<kind>` (`src/client/artifacts/types.ts`) | `import.meta.glob` in `src/client/artifacts/registry.tsx` |
| A synthetic habitat | `fixtures/habitats/<name>.json` | a `HabitatSummary` | `import.meta.glob` in `src/server/seed.ts` |

- Globs are resolved by Vite at build time, so discovery is identical in `pnpm dev`, `pnpm test` and the built server (`pnpm build && pnpm start`).
- `<kind>` must be an `ArtifactKind`: image, exhibit, sky, sound, media, task, dream, text. The folder `fallback` renders kinds with no folder.
- Artifacts are stored generically (kind + JSON payload, habitat-scoped). A new kind needs no table. The store assigns artifact IDs.
- Capability names are stable `<faculty>.<verb>` (`museum.find`, `sky.position`, `dream.record`, `task.create`).
- Every organ declares effect (compute/read/write/delegate), connection state with a next step, timeout, allowed targets, required grants and outgoing data classes.
- Every result carries provenance: source identity, retrieved/as-of time, rights and credit, data origin (fictional/owner/public) and execution (local/live/cache/simulated). A simulated result stays labelled everywhere.
- Organs throw `OrganFailure` for actionable states. They get `fetch`, `now` and a dated `cache` from the context, so tests inject a recorded transport and a clock.
- Code may route by capability or artifact kind. It must never branch on a demo phrase, persona or fixture ID.
- Tests (`tests/**/*.test.ts`) stay offline and use dated, credited recorded responses. Live calls are separate smokes (`pnpm smoke:aic`).

## Ownership

| Paths | Owner |
| --- | --- |
| `package.json`, `pnpm-lock.yaml`, `src/shared/**`, `src/server/app.ts`, `src/server/store.ts`, `src/server/migrations.ts`, `src/server/executor.ts`, `src/server/registry.ts`, `src/server/boot.ts`, `src/server/main.ts`, `src/client/artifacts/registry.tsx`, `src/client/artifacts/types.ts`, `src/client/components/Provenance.tsx`, `src/client/api.ts`, CI, `.kiro/**` | foundation |
| `src/client/theme/**`, `src/client/creature/**` | identity |
| `src/client/artifacts/image/**`, `exhibit/**`, `text/**`, `fallback/**` | experience |
| `src/client/artifacts/sky/**`, `sound/**` | science-and-play |
| `src/client/artifacts/media/**` | media |
| `src/client/artifacts/dream/**`, `task/**`, `fixtures/connectors/**` | connectors |

Need a dependency, a table or a contract field? Ask the foundation owner; do not edit those files in a package branch.
