# Requirements: 005 Cognition and Agency (A1 core seams)

Source: build specification §3 (organ contract) and §5 (memory, initiative, authorization and recovery), and the independent C005 plan review (points 1–11). A1 is a gate: it fixes the shapes, tables and store calls that the memory, turn-loop, work/effects, organ and experience lanes build on, so none of them edits foundation files.

## R1 Memory a person can correct
1. A claim SHALL store habitat, source reference, author, observation class (user_report, observation, imported_measurement, computed, external_fact, model_inference, symbolic), domain, effective instant or interval, uncertainty, consent for future use, exclusion from model use and status (active, superseded, withdrawn, forgotten).
2. Claims SHALL link as supports, supersedes, contradicts or inspired, only within one habitat.
3. Claim text SHALL be searchable with SQLite FTS5, scoped to one habitat.
4. A correction SHALL add the new claim, link it `supersedes` and mark the old claim superseded in one transaction.
5. Forgetting SHALL purge text and quote from the row and the index and keep non-content metadata.
6. A retrieval result SHALL carry each claim with a "why" explanation, what was withheld and why, and conflicts to ask about.

## R2 Initiative and unfinished work
1. A standing intention SHALL record outcome, evidence, trigger and next check, expiry, allowed capabilities, cost/time/call bound, interruption preference and status.
2. A job SHALL record kind, intention, parent, lease owner and expiry, attempts, checkpoint and status (queued, leased, succeeded, failed, cancelled).
3. Only the owner of a live lease SHALL checkpoint, finish or release a job. An expired lease SHALL pass to the next worker; spent attempts SHALL fail the job.
4. An invitation SHALL be offered once per subject and material change, with reason and evidence, and SHALL support shown, dismissed, snoozed and accepted. Quiet hours SHALL be stored per habitat.
5. Background services SHALL plug in through a boot lifecycle hook and SHALL use the foreground executor.
6. On startup, unknown effects SHALL be reconciled through the organ's optional scoped read, never a write.

## R3 Global spend
1. One durable budget row per provider account (openai: US$10.00) SHALL be reserved in the same transaction as the grant and the usage row.
2. Two concurrent reservations SHALL NOT exceed the cap. Unknown cost SHALL stay reserved across restart. Per-habitat grants SHALL still apply.

## R4 Turns and artifacts
1. A turn request SHALL carry selected media IDs (resolved server-side later), never URLs or bytes.
2. The stream SHALL define text delta, tool start/result, approval, work, receipt and cancelled events, and a turn MAY end cancelled.
3. Artifact kinds SHALL include tarot, chart, story, nutrition, note, research and invitation, each with a payload schema.

## R5 Evidence
Offline contract tests for each seam; typecheck, test and build pass in CI.
