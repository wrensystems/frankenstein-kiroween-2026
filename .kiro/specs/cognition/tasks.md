# Tasks: 005 Cognition and Agency

## A1 core seams (gate, branch c005/core)
- [x] 1.1 Claims, claim links, FTS5, correction and forget in the store; retrieval result shape with "why". _R1_
- [x] 1.2 Intentions, leased jobs with checkpoints, invitations, quiet hours; lease API. _R2.1–R2.4_
- [x] 1.3 Lifecycle hook for background services; Recall slot; `Organ.reconcile` and startup reconciliation runner. _R2.5–R2.6_
- [x] 1.4 Global `provider_budgets` row (openai US$10.00) reserved with grant and usage in one transaction. _R3_
- [x] 1.5 `TurnRequest.mediaIds`; stream events; cancelled turns; cancel route stub. _R4.1–R4.2_
- [x] 1.6 Kinds tarot, chart, story, nutrition, note, research, invitation. _R4.3_
- [x] 1.7 Pinned `openai` 7.69.0 and `playwright-core` 1.65.2 (no browser download).
- [x] 1.8 Offline contract tests (`tests/cognition.test.ts`). _R5_

## After the gate (each lane branches from the A1 merge)
- [ ] 2.1 A2 turn loop: SDK streaming, cancel, media resolution, recall before each call, recorded fake-transport tests.
- [ ] 2.2 Memory: retrieval with consent/time/provider filters, one-hop links, "why", remember/correct/forget routes; correction test across sessions.
- [x] 2.3 Work and effects: due-work tick service, invitations with quiet hours, Todoist crash-after-dispatch restart test with one remote create. (c005/agency)
  - [x] 2.3.1 Triggers: `sky.viewing` clear window (watch + localDate) and a returning motif in the habitat's own claims (`change` trigger).
  - [x] 2.3.2 Research assignment: child job of an intention, narrower scope and budget, two public sources, checkpointed, resumes after a crash; `research` artifact + invitation.
  - [x] 2.3.3 `browser.read`: pinned chromium-headless-shell, fresh context, downloads denied, every request and redirect hop allowlisted.
  - [x] 2.3.4 Todoist `reconcile` via `find-tasks` (fingerprint match, adopt one; otherwise needs review).
  - [ ] 2.3.5 UnderSelf `reconcile` (record_dream ambiguity stays needs_review until then).
- [ ] 2.4 Organ packs and renderers for the new kinds.
- [ ] 2.5 Experience on fixture events; E2E smoke after the first memory-to-turn slice.
