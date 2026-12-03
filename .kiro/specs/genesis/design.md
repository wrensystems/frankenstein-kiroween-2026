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

## Known limits

- The fixture provider does not read free text; only explicit controls invoke organs.
- Spend reservation and settlement for live inference are not built (usage steps are accepted and ignored).
- Consent filtering of history sent to a provider arrives with cognition (005).
- AIC images are not shown inline while the challenge stands.
