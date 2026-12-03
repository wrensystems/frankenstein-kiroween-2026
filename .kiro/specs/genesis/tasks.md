# Tasks: 004 Genesis

## Checkpoint 1 — scaffold and first vertical slice (foundation)
- [x] 1.1 One package: React/Vite client, Fastify server, better-sqlite3 store, zod contracts; scripts dev/build/typecheck/test/start. _R4, R6_
- [x] 1.2 Shared contracts: organ registration, request, result, failure, artifact kinds, turn events, inference provider. _R4.1–R4.3_
- [x] 1.3 File-discovered registries for organs, routes, renderers, habitats. _R4.4_
- [x] 1.4 `museum.find` against the live AIC API with a dated cleared cache; credited image in the browser. _R1.1–R1.3, R1.5_

## Checkpoint 2 — foundation PR
- [x] 2.1 API shapes for exhibits, encounter replay, habitats and media upload (pushed first). _R2, R3_
- [x] 2.2 Exhibit save/list/get; turns, calls and artifacts persisted and replayed after reload and restart without inference. _R2.1–R2.3_
- [x] 2.3 Second fictional habitat with a different history; session switch; visible reset; data dir outside repo and OneDrive. _R3_
- [x] 2.4 The Met as the embeddable alternate collection; AIC records link out; source labelled on every image. _R1.4_
- [x] 2.5 Responses-shaped provider interface; fixture default; OpenAI adapter gated by key, model and egress approval. _R5_
- [x] 2.6 CI: frozen install, typecheck, build, offline vitest on PR and push to main. _R6.1_
- [x] 2.7 Kiro steering, agents for connector and experience specialists, organ contract test hook. _§7_

## Checkpoint 3 — parallel packages (owners in `.kiro/steering/contracts.md`)
- [ ] 3.1 Experience: encounter UI, image/exhibit/text/fallback renderers, keyboard and narrow layouts.
- [ ] 3.2 Science and play: `sky.position` with Astronomy Engine; sky and sound renderers with an editable motif.
- [ ] 3.3 Media: selected-image upload/preview implementing `ApiPaths.media`; camera and microphone permissions tried independently.
- [ ] 3.4 Connectors: UnderSelf and Todoist contract fixtures (discovery, normal, expired auth, meaningful error).
- [ ] 3.5 If approved: first capped image/tool exchange with the live provider and one real task write.
