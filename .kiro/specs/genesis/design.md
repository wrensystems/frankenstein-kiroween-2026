# Design: 004 Genesis foundation

## Shape

One TypeScript package. Vite builds the React client to `dist/client` and the Fastify server (SSR build) to `dist/server`; `pnpm start` serves both from one origin. `pnpm dev` runs the same server through Vite middleware mode.

```mermaid
flowchart LR
  B[Browser shell] -- POST /api/turns --> T[turns route]
  T --> P[InferenceProvider<br/>fixture by default]
  P -- tool_call --> X[executor]
  X --> R[registry: organs/*/index.ts]
  R --> M[museum.find]
  M -- live --> MET[(Met API + images)]
  M -- live --> AIC[(AIC API)]
  M -- fallback --> C[(organ_cache + FTS5)]
  X --> S[(SQLite store)]
  T -- NDJSON events --> B
  B -- GET /api/encounter --> S
```

## Decisions

| Decision | Choice | Why |
| --- | --- | --- |
| Discovery | `import.meta.glob` for organs, routes, renderers, habitats | Resolved at build time, identical in dev, tests and the built server; adding a file needs no shared edit. |
| Storage | better-sqlite3 12.11.1, WAL, foreign keys, FTS5, append-only migrations | 13.x ships no Windows prebuilt; 12.11.1 does. Artifacts are kind + JSON so later kinds add no table. |
| Turn stream | NDJSON over `POST /api/turns` | Works with `fetch` streaming; every event is a `TurnEvent` validated on both sides. |
| Durable IDs | `turn_`, `call_`, `art_` UUIDs assigned by the server | Replay and recovery do not depend on a provider conversation ID. |
| Sessions | HttpOnly SameSite=Lax cookie → `sessions.habitat_id` | The server derives the habitat; the browser cannot claim one. |
| Images | The Met embeds (`embed: direct`); AIC records link out (`embed: link_out`) | www.artic.edu/iiif answers embedded requests with a Cloudflare challenge (2026-12-03). Proxying around it is refused. |
| Met search | `/v1.1/search` then `/v1/objects/{id}` | `/v1/search` was retired on 2026-10-01 (HTTP 410). |
| Cache | Per collection, rights-cleared hits only, keyed by query, FTS5 for the closest earlier search | Keeps the encounter open during outages with an honest date. |
| Inference | `InferenceProvider` with Responses-shaped items; fixture default; OpenAI adapter behind key + model + egress approval | Swaps provider without touching routes; nothing leaves the machine by default. |
| Data dir | `%LOCALAPPDATA%\frankenstein` (XDG elsewhere), `FRANKENSTEIN_DATA_DIR` override | Outside the repo and outside OneDrive sync. |

## Data model (migrations 1–3)

`habitats` ← `sessions`, `turns` ← `turn_messages` (+FTS5), `tool_calls`, `artifacts` (kind, payload_json, provenance_json, seed_key), `effects` (UNIQUE habitat + effect key, status claimed → dispatched → confirmed / unknown / needs_review, payload fingerprint, remote ID), `organ_cache` (+FTS5). Every row except the public cache belongs to a habitat. A habitat reset clears turns and artifacts but keeps effects, so a retried write cannot run twice.

## API

See `ApiPaths` in `src/shared/contracts.ts`: session, habitat select/reset, turns (stream), turn record, encounter history, artifacts, exhibits (save/list/get), media upload (contract only; the media package implements the route).

## Authority boundaries (review of PR #3)

| Boundary | Mechanism |
| --- | --- |
| Writes and delegations | `approvals` table; preview → approve by the same session; executor consumes a matching unexpired approval (habitat, actor, capability, target, payload fingerprint) right before dispatch. |
| Habitat isolation | Composite `(habitat_id, id)` keys and foreign keys on turns, messages, calls and artifacts (migration 4); every child query filters by habitat. |
| Shared cache | `publicCache` accepts only public origin, public sensitivity and displayable rights. |
| Effects | Reuse compares capability, destination and payload; `dispatched` → `unknown` at startup; retry only via `retryAfterProof`. |
| Live inference | `inference_grants` with a micro-USD ceiling; per-call reservation in `input.egress`; usage settles or stays ambiguous. |
| HTTP | Host must be loopback (or the hosted public origin); unsafe methods need a same-origin `Origin` / `Sec-Fetch-Site`; non-loopback bind needs hosted mode. |

## Known limits

- The fixture provider does not read free text; only explicit controls invoke organs.
- No standing grants yet: every write needs its own approval. `requiredGrants` is descriptive (upstream scopes shown to the person); the executor does not check it (005).
- Scoped reconciliation reads for `unknown` effects and the due-work tick are Campaign 005.
- Live usage cost must be reported by the adapter; without it the reservation stays as an ambiguous charge. No settlement UI yet.
- The live adapter uses raw `fetch`; the pinned official SDK replaces it at live qualification.
- Hosted mode has no sign-in yet; it is for synthetic judge deployments only (006).
- Consent filtering of history sent to a provider arrives with cognition (005).
- AIC images are not shown inline while the challenge stands.
