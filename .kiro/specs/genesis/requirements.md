# Requirements: 004 Genesis

Source: build specification §2 (construction decisions), §3 (organ contract), §6 (embodiment) and §7 row 004, plus the owner's Genesis brief (foundation first, shared contracts, extend-by-file, offline CI, no live inference without approval).

**Acceptance for the slice:** a person can follow their own input to an inspectable source and a persisted result.

## R1 Start from the browser
As a visitor, I want to type a request and see a credited artwork, so that I can follow my input to a real source.

1. WHEN the person sends a turn with the museum control THEN the server SHALL run `museum.find` through the organ registry and stream text, tool and artifact events to the same page.
2. WHEN the query changes THEN the result SHALL change. No code SHALL branch on a demo phrase, persona or fixture ID.
3. Each image SHALL show its title, maker, date, collection, credit line, licence, retrieval time and execution (live or cache) beside it.
4. IF an image host refuses embedded requests THEN the record SHALL stay visible with its credit and a link the person opens; the system SHALL NOT proxy around the refusal.
5. WHERE a collection is unreachable, the system SHALL show its last cleared result with the cache date, or say it is unavailable with a next step.

## R2 Save, reopen and replay
1. The person SHALL be able to save selected image artifacts as an exhibit; each item keeps its source, credit and link.
2. Every turn, message, tool call and artifact SHALL be persisted in SQLite before the turn is reported complete, under a durable turn ID.
3. WHEN the page reloads or the server restarts THEN the encounter and exhibits SHALL reappear from storage without a new inference call.

## R3 Synthetic habitats
1. The deployment SHALL seed at least two fictional habitats with different dated histories (dreams, journal entries, a changed interest, an unfinished promise, an uncertain recollection).
2. The server SHALL derive the habitat from the session; IDs from the browser grant nothing beyond selecting a synthetic habitat.
3. A visible reset SHALL clear the current habitat's encounters and exhibits and restore its starting history, leaving other habitats untouched.
4. The runtime database SHALL live outside the repository and outside synced folders by default.

## R4 Shared contracts and extension
1. All wire, organ and storage shapes SHALL be zod schemas in `src/shared/contracts.ts`, validated at ingress, organ return and storage import.
2. An organ registration SHALL declare name, argument and result schemas, effect, connection state with next step, allowed targets, grants, outgoing data classes and timeout.
3. A result SHALL record source identity, retrieved/as-of time, rights and credit, data origin and execution separately.
4. New organs, routes, renderers and habitats SHALL be added as files and discovered at build time, with no shared-file edit.
5. Artifacts SHALL be stored generically (kind + JSON payload, habitat-scoped) for every planned kind.

## R5 Inference
1. The default provider SHALL be a fixture that calls no model, honours explicit controls only and is labelled as a fixture in the UI.
2. The provider interface SHALL carry text, selected images and named tool calls/results in the OpenAI Responses shape.
3. A live provider SHALL require a key, a pinned model ID and explicit egress approval; none is used in this slice.

## R6 Verification
1. `pnpm install --frozen-lockfile`, `pnpm typecheck`, `pnpm build` and `pnpm test` SHALL pass in CI on every pull request and push to main, offline.
2. Live calls SHALL be separate recorded smokes stating source, time, HTTP status and rights.
