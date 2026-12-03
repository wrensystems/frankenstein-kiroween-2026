# Design: 005 Cognition and Agency, A1 seams

Shapes live in `src/shared/contracts.ts`. Tables are migration 5 in `src/server/migrations.ts`. Every child row carries `habitat_id`; links and job/invitation references use composite `(habitat_id, id)` foreign keys.

## Tables (migration 5)

| Table | Key columns | Notes |
| --- | --- | --- |
| `turns` (rebuilt) | status adds `cancelled` | Rows and children kept. |
| `claims` + `claims_fts` | text, source kind/id/quote, author, observation_class, domain, effective_from/to, uncertainty, data_origin, sensitivity, consent_future_use, excluded_from_model, status | FTS5 triggers on insert, delete and text update. Forget sets text '' and quote NULL. |
| `claim_links` | from, to, kind | UNIQUE (habitat, from, to, kind); no self links. |
| `intentions` | outcome, evidence, trigger, next_check_at, expires_at, allowed capabilities, bound, interruption, status | |
| `jobs` | kind, intention, parent, dedupe_key, status, run_after, lease_owner, lease_expires_at, attempts, max_attempts, checkpoint, result | CHECK: leased ⇔ owner and expiry set. UNIQUE (habitat, dedupe_key). |
| `invitations` | subject, change_key, question, reason, evidence, status, snoozed_until, shown_at | UNIQUE (habitat, subject, change_key) = once per material change. |
| `quiet_hours` | habitat, start, end (local HH:MM) | |
| `inference_usage` | + account | Settlement moves the same amount on the grant and the account ledger. |

The account budget is NOT in the habitat database. `provider_budgets` lives in one machine-wide SQLite ledger (`src/server/spend-ledger.ts`, `%LOCALAPPDATA%\frankenstein\provider-budget.sqlite`, not moved by `FRANKENSTEIN_DATA_DIR`), seeded `openai` = 10 000 000 µUSD, so every checkout and qualification database shares one US$10 cap. The ledger reserves first (guarded UPDATE); the grant and usage row follow, and the ledger is released if they fail. A crash in between over-reserves, never under-reserves. A charge above its reservation sets `exhausted`, keeps the observed cost, revokes the grant at its ceiling, and refuses every later reservation until a person reviews it. The provider-side project limit stays the final hard stop.

## Store calls

```ts
store.memory(habitatId): MemoryStore   // src/server/store-memory.ts
  add(ClaimInput) · get(id) · list({status, domain, sourceId, limit}) · search(text, {status, limit}): ClaimHit[]
  setStatus(id, status, reason)        // CLAIM_TRANSITIONS; forgotten purges text, quote, note, reason and deletes touching links
  setFlags(id, {consentFutureUse, excludedFromModel})
  link({fromClaimId, toClaimId, kind, note}) · links(claimIds) · supersede(oldId, ClaimInput, reason)

store.work(habitatId): WorkStore       // src/server/store-work.ts
  addIntention(actorId, IntentionInput) · getIntention · listIntentions · setIntentionStatus · setNextCheck
  enqueue(JobInput) -> {created, job} · getJob · listJobs
  heartbeat(id, lease, leaseMs) · checkpoint(id, lease, value) · finish(id, lease, outcome) · release(id, lease, runAfter) · cancel(id)
  // lease = leaseOf(job) = { owner, attempt }: the attempt is a generation token, so a re-leased same-name worker is fenced
  offerInvitation(InvitationInput) -> {created, invitation} · dueInvitations(at) · lastInvitationFor(subject) · setInvitationStatus
  getQuietHours() · setQuietHours(q | null)

store.leaseJobs(owner, {leaseMs, limit, kinds})   // BEGIN IMMEDIATE; queued+due or lease expired; attempts+1
store.dueIntentions() · store.expireIntentions() · store.effectsInState(status)
store.reserveInference(habitat, provider, account, usd, turnId) · store.settleInference(...) · store.providerBudget(account)
```

## Hooks

| Hook | Where | Contract |
| --- | --- | --- |
| Background service | `src/server/<lane>/service.ts` default `HostService` | `start(host)` before listen, `stop()` on shutdown. `host.execute` is the foreground executor; a job passes `host.jobId` and the intention's `actorId`. |
| Recall | `src/server/memory/index.ts` default `(store) => Recall` | `retrieve(habitatId, RetrievalQuery): RetrievalResult`. Without it boot installs an empty recall with `ready: false`. Exposed as `app.frank.recall`. |
| Reconcile | `Organ.reconcile?(effect, ctx)` → `ReconcileVerdict` | Called by `reconcileUnknownEffects` at boot (and by the work tick if it wants). No approval in ctx. |
| Context | `organContext(deps, organ, host, signal)` in `executor.ts` | The single way any caller builds an `OrganContext`. |
| Settlement | `execute(deps, req, host, signal, persist)` | An organ's `confirmed` is held until `persist` (store artifacts and call) succeeds, in one transaction. A failed store or invalid result leaves the effect `unknown` with its remote ID for `reconcile()`. |
| Memory seed | `export function seed(store, habitatId)` in `src/server/memory/index.ts` | Called inside each habitat's seeding transaction, on boot and after reset; idempotent and synchronous. |
| Provider state | `providerState` on `InferenceStep`/`InferenceItem` `tool_call` | Adapter-private, in memory for the turn only; never streamed, logged or stored. |
| Budget | `GET /api/inference/budget` → `ProviderBudget` | The provider account's global row. |

`requiredGrants` is descriptive: upstream scopes shown to the person. The executor does not check it; an adapter whose scopes are missing reports `unlinked` or `expired`.

## Turn stream

`TurnRequest.mediaIds` (≤ 4 stored media IDs). New `TurnEvent`s: `text.delta`, `approval.required` (ApprovalRecord), `work` (WorkUpdate), `receipt` (Receipt), `turn.cancelled`. Tool start/result stay `tool.started`, `tool.completed`, `tool.failed`. `POST /api/turns/:turnId/cancel` is a 501 stub until the streaming loop lands.

## Artifact kinds

`tarot`, `chart`, `story`, `nutrition`, `note`, `research`, `invitation`, each with a payload schema. The `fallback` renderer shows them until a lane adds `src/client/artifacts/<kind>/`.

## Lanes after this gate

| Lane | Owns | Uses |
| --- | --- | --- |
| Turn loop (foundation A2) | `routes/turns.ts`, `inference/**` | SDK streaming, `mediaIds` resolution, `recall` before each provider call, global budget, new events, cancel. |
| Memory | `src/server/memory/**`, `routes/memory.ts` | `store.memory`, `Recall`, `ClaimAction`, `RetrievalResult`. |
| Work and effects | `src/server/work/**`, `routes/work.ts`, `routes/invitations.ts` | `store.work`, `leaseJobs`, `HostService`, `reconcileUnknownEffects`, quiet hours. |
| Organ packs | their organ folders and renderers | new kinds; `reconcile()` for writes. |
| Browser | its organ folder | `playwright-core` 1.65.2 with the installed `chromium_headless_shell-1255`; no browser download. |

## Known limits

- The store does no policy: consent, time and provider filtering, one-hop expansion and quiet-hours checks are lane code.
- An exhausted account has no review screen yet; clearing it is a manual ledger edit until the mind lane adds one.
- The cap holds per machine user: a second machine or user needs the provider-side project limit.
- Jobs left leased by a dead process wait for their lease to expire.
