---
inclusion: fileMatch
fileMatchPattern: ["tests/**", "src/server/organs/**", "fixtures/**"]
---

# Testing and credit discipline

- `pnpm test` is offline. Organs get a recorded transport (`tests/helpers/recorded.ts`) and an injectable clock; an unrecorded host throws.
- A recorded response is dated and credited: source, request, retrievedAt, HTTP status, rights, and which fields are illustrative. Record with a script (e.g. `scripts/record-met.mjs`), not by hand.
- Live calls are separate smokes (`pnpm smoke:museum`) whose output is the record: source, time, status, rights.
- Test behaviour a person relies on: a different query gives a different result, a fallback is labelled with its date, a failure names its next step, replay needs no inference.
- Display only rights-cleared media and show its credit beside it. Keep the upstream object ID and page link.
- A fixture with an invented external ID is labelled simulated everywhere.
