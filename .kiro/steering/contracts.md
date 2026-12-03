---
inclusion: always
---

# Contracts and file ownership

All shapes that cross the wire, an organ boundary or the store live in `src/shared/contracts.ts` (zod schema + inferred type). Validate at HTTP ingress, at organ return and at storage import. Do not edit it outside the foundation package: ask for a contract change instead.

## Extend by adding files, never by editing shared ones

| To add | Create | Default export | Found by |
| --- | --- | --- | --- |
| Organ capabilities | `src/server/organs/<name>/index.ts` (other files in the folder are private helpers) | an `Organ` or an `Organ[]` (`src/shared/contracts.ts`); capability names must be unique across all folders | `import.meta.glob` in `src/server/registry.ts` |
| HTTP routes | `src/server/routes/<name>.ts` | a `FastifyPluginAsync`; paths start with `/api/` | `import.meta.glob` in `src/server/app.ts` |
| An artifact renderer | `src/client/artifacts/<kind>/index.tsx` | an `ArtifactRenderer<kind>` (`src/client/artifacts/types.ts`) | `import.meta.glob` in `src/client/artifacts/registry.tsx` |
| A synthetic habitat | `fixtures/habitats/<name>.json` | a `HabitatSummary` | `import.meta.glob` in `src/server/seed.ts` |

- Globs are resolved by Vite at build time, so discovery is identical in `pnpm dev`, `pnpm test` and the built server (`pnpm build && pnpm start`).
- `<kind>` must be an `ArtifactKind`: image, exhibit, sky, sound, media, task, dream, text. The folder `fallback` renders kinds with no folder.
- Artifacts are stored generically (kind + JSON payload, habitat-scoped). A new kind needs no table. The store assigns artifact IDs.
- Capability names are stable `<faculty>.<verb>` (`museum.find`, `sky.position`, `dream.record`, `task.create`).
- Every organ declares effect (compute/read/write/delegate), connection state with a next step, timeout, allowed targets, required grants and outgoing data classes.
- Every result carries provenance: source identity, retrieved/as-of time, rights and credit, data origin (fictional/owner/public) and execution (local/live/cache/simulated). A simulated result stays labelled everywhere.
- External writes go through `ctx.effects` (table `effects`, unique per habitat and effect key): `claim` before the remote call, `update` to dispatched, then confirmed only after an independent read; unknown or needs_review otherwise. A claim that returns `claimed: false` (or a `conflict` on capability, destination or payload) must not write again. Returning `unknown`/`needs_review` to `claimed` needs `retryAfterProof` with evidence of non-application. On startup, `dispatched` effects become `unknown`; scoped reconciliation reads arrive in Campaign 005. Resetting a habitat keeps its effects.
- Organs throw `OrganFailure` for actionable states. They get `fetch`, `now` and a dated `publicCache` from the context, so tests inject a recorded transport and a clock.
- `publicCache` is for public results only: `put` refuses anything whose provenance is not public origin, public sensitivity and displayable rights. Habitat or private data goes in habitat-scoped storage (artifacts, effects). Every habitat child row and query carries `habitat_id`.
- A `write` or `delegate` organ runs only with a person's approval of that exact capability, target and payload fingerprint (`POST /api/approvals` then `/approve`), consumed by the executor right before dispatch and passed as `ctx.host.approval`. `target(args)` is required for write/delegate (registration fails without it) and must lie within an `allowedTargets` entry: same URL origin with a path boundary, or the same namespace continued after `/`. Never a raw string prefix. Compute and read organs need no approval. Tool results and user-supplied IDs never create approvals.
- Live inference needs a per-habitat egress grant with a ceiling (`POST /api/inference/grants`); a provider with `egress: true` must implement `maxCost(input)` from the pinned price table (`src/server/inference/pricing.ts`: bounded input, `max_output_tokens`), the turn loop reserves that amount or refuses, and the provider refuses unless `input.egress.reservedUsd` covers the bound. Unknown models are refused.
- Code may route by capability or artifact kind. It must never branch on a demo phrase, persona or fixture ID.
- Tests (`tests/**/*.test.ts`) stay offline and use dated, credited recorded responses. Live calls are separate smokes (`pnpm smoke:museum`).

## Ownership

| Paths | Owner |
| --- | --- |
| `package.json`, `pnpm-lock.yaml`, `src/shared/**`, `src/server/app.ts`, `src/server/store.ts`, `src/server/migrations.ts`, `src/server/executor.ts`, `src/server/registry.ts`, `src/server/boot.ts`, `src/server/main.ts`, `src/client/artifacts/registry.tsx`, `src/client/artifacts/types.ts`, `src/client/main.tsx`, `src/client/api.ts`, `src/server/routes/{session,turns,encounter,exhibits}.ts`, `src/server/inference/**`, `fixtures/habitats/**`, `.github/**`, `.kiro/**` | foundation |
| `src/client/theme/**`, `src/client/creature/**` | identity |
| `src/client/**` except foundation and identity paths, incl. `src/client/artifacts/image/**`, `exhibit/**`, `text/**`, `fallback/**` | experience |
| `src/client/artifacts/sky/**`, `sound/**` | science-and-play |
| `src/client/artifacts/media/**`, `src/server/routes/media.ts` (implements `ApiPaths.media` with `MEDIA_LIMITS`) | media |
| `src/client/artifacts/dream/**`, `task/**`, `fixtures/connectors/**`, their organ folders | connectors |

Need a dependency, a table or a contract field? Ask the foundation owner; do not edit those files in a package branch.
