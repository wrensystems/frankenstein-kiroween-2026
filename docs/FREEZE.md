# Frankenstein freeze

Status: development is concluded at this commit. Frankenstein is not submitted to Kiroween 2026. This is an owner decision.

## Commit

- Final implementation commit: 04d6e8809bd8fcc108a4b13f9a40629b9c8bea31.
- Freeze commit and tag: see the git history after this file.
- Tag: frankenstein-freeze-2026.

## Campaigns

- 001 Assimilation: complete. Recon documents for the Agentware reference.
- 002: complete.
- 003: planning, completed before construction.
- 004 Genesis: complete. PRs #1 to #6 merged.
- 005 Cognition and Agency: complete. PRs #7 to #20 merged.
- 006, 007, 008: cancelled.

## Working

- Live OpenAI inference through the Responses API, model gpt-6.2-sol. Qualified 2026-12-04: tool choice from words, multi-step turns, memory, a correction that changes the next answer, the Why panel, Stop and cancel, and image reading.
- Museum discovery: Metropolitan Museum of Art and Art Institute of Chicago.
- Sky: Astronomy Engine positions.
- Sound: editable Web Audio.
- Astrology, tarot, numerology.
- Weather viewing, books, nature.
- Trivia, story game, music lookup.
- Food lookup, meal log, notes.
- Personal memory with corrections.
- Background work, invitations and research. They survive a restart, tested with fixture inference.
- Persistence across restart.
- Selected-image upload.

## Simulated or not qualified

- UnderSelf, Todoist and Notion use fixture transports. They are labelled simulated.
- No external write is independently verified. No Todoist credentials were authorized.
- Browser operation is limited to loopback pages.
- Camera and microphone are built but not exercised through a real browser permission prompt.
- Sound was not heard through speakers.
- Fixture inference is the default when no key is present.

## Verification

- Final CI: GitHub Actions run 47411882084 on 04d6e88, success.

## API spend

- US$0.04 spent of the US$10 ceiling.
- US$0.16 held in the machine-wide ledger from a deleted qualification scratch database. The app cannot release it.
- US$9.79 authorization remaining.

## Launch

1. `git pull`
2. `pnpm install`
3. `pnpm build`
4. `pnpm start`
5. Open http://127.0.0.1:4317

Live AI needs a key in `%LOCALAPPDATA%\frankenstein\openai-key.txt`. See README, section "Live model". Without a key the fixture provider runs.
