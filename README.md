# Frankenstein

An observant correspondent that reaches the world through real services ("organs") and shows where everything it brings back came from.

Kiroween 2026 entry. Everything in this repository uses synthetic habitats: invented people, public cities and rights-cleared media.

## Run it

Needs Node 22 and pnpm 10.33.2 (`corepack enable`).

```sh
pnpm install
pnpm build
pnpm start        # http://127.0.0.1:4317
```

`pnpm dev` runs the same server with the client served from source. `pnpm test` runs offline checks with recorded responses. `pnpm smoke:museum owl` makes one live museum call and prints what came back.

The server listens on loopback only. A non-loopback `HOST` needs `FRANKENSTEIN_HOSTED=1` and `FRANKENSTEIN_PUBLIC_ORIGIN` (synthetic habitats only; no sign-in yet).

The database lives outside the repository: `%LOCALAPPDATA%\frankenstein` on Windows, `~/.local/share/frankenstein` elsewhere, or `FRANKENSTEIN_DATA_DIR`. A restart keeps the old conversation. To try the app from a clean start without touching that data, point `FRANKENSTEIN_DATA_DIR` at an empty scratch folder (for example `FRANKENSTEIN_DATA_DIR=/tmp/frank-scratch pnpm start`, or `$env:FRANKENSTEIN_DATA_DIR='C:\temp\frank-scratch'` in PowerShell) and delete the folder afterwards.

Two things do **not** follow `FRANKENSTEIN_DATA_DIR`. Notes you approve are written as Markdown files to `%LOCALAPPDATA%\frankenstein\workspace\<habitat>\` (`~/.local/share/frankenstein/workspace/<habitat>/` elsewhere); `FRANKENSTEIN_WORKSPACE_ROOT` moves that folder, and it must be outside the repository. The US$10 spend ledger is `%LOCALAPPDATA%\frankenstein\provider-budget.sqlite` (`~/.local/share/frankenstein/provider-budget.sqlite` elsewhere), shared by every data folder on this machine. For a scratch run, also set `FRANKENSTEIN_WORKSPACE_ROOT` to an empty folder and delete it afterwards. Keep the ledger: it holds your real spending ceiling.

To return one habitat to its starting history, click the habitat name in the page header, then **Start over...**, then confirm.

Inference defaults to a labelled fixture that calls no model; type a subject and press **Museum search**.

## Live services

By default nothing but the two museum APIs is contacted. The language model, UnderSelf and Todoist are all stand-ins: UnderSelf and Todoist answer from fixtures (invented data, labelled **Simulated**), and nothing you approve is saved in a real account.

| Variable | What it does |
|---|---|
| `FRANKENSTEIN_INFERENCE` | `fixture` (default) or `openai`. |
| `OPENAI_API_KEY` or `FRANKENSTEIN_OPENAI_KEY_FILE` | The OpenAI key, needed with `openai`. See "Live model" below. |
| `FRANKENSTEIN_OPENAI_MODEL` | Optional. Defaults to the pinned `gpt-6.2-sol`; only models in `src/server/inference/pricing.ts` load. |
| `FRANKENSTEIN_CONNECTORS` | `fixture` (default) or `http`. With `http`, UnderSelf and Todoist talk to the real services. |
| `FRANKENSTEIN_UNDERSELF_KEY` | UnderSelf connection key, read by `http` mode. |
| `FRANKENSTEIN_TODOIST_TOKEN` | Todoist access token, read by `http` mode. |
| `FRANKENSTEIN_TODOIST_PROJECT` | The one Todoist project tasks may be created in. |

Set them in the shell that runs `pnpm start`, then restart. The "What can we do?" sheet and each approval card show whether a faculty is Simulated or Live. Writes always ask you first.

### Live model

Frankenstein uses the OpenAI Responses API with `gpt-6.2-sol` (US$2 input and US$10 output per million tokens, checked 2026-12-03 on the OpenAI pricing page) at medium reasoning effort. All live calls together can spend at most **US$10.00**: the app keeps that ceiling in its own database and reserves each call's maximum cost before sending it. A call that does not fit is refused, and nothing is sent.

1. Create an API key at [platform.openai.com/api-keys](https://platform.openai.com/api-keys). Give it a project spending limit of US$10 there too.
2. Save the key in a file **outside** this folder, for example `C:\Users\<you>\.frankenstein\openai.key`. The app refuses a key file inside the repository. Never paste the key into chat, code or `.env` files here.
3. Run one capped test exchange (at most 3 calls, a US$0.25 grant, fictional data). It prints the model, tokens and cost:
   ```powershell
   $env:FRANKENSTEIN_OPENAI_KEY_FILE = "$HOME\.frankenstein\openai.key"
   pnpm exec tsx scripts/smoke-live-mind.ts
   ```
4. Start the app with the live model:
   ```powershell
   $env:FRANKENSTEIN_INFERENCE = "openai"
   $env:FRANKENSTEIN_OPENAI_KEY_FILE = "$HOME\.frankenstein\openai.key"
   pnpm start
   ```
5. Allow this habitat to send data to the model, with its own ceiling (until there is a screen for it), from the browser console on the app page:
   ```js
   await fetch('/api/inference/grants', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ providerId: 'openai-responses', maxCostUsd: 2, hours: 2 }) }).then((r) => r.json())
   ```
   `GET /api/inference/budget` shows what is left of the US$10.00.
6. A call that was stopped or cut off before OpenAI reported its usage keeps its maximum cost held. `GET /api/inference/usage?status=ambiguous` lists those calls. After you check the [OpenAI usage page](https://platform.openai.com/usage) and see that nothing was charged, release one from the browser console on this computer (the app records your session and the time):
   ```js
   await fetch('/api/inference/usage/<usageId>/release', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm: true }) }).then((r) => r.json())
   ```

The key is read from the environment or the file only. It is never logged, stored or sent anywhere but OpenAI. Requests use `store: false`. Remembered notes go to the model only when you allowed them for later use and did not exclude them from model use. Pictures you select go as low-detail images.

## Sources

- The Metropolitan Museum of Art Collection API: Open Access data and public-domain images, CC0.
- Art Institute of Chicago API: data CC0. Its image server currently refuses embedded requests, so AIC records show their credit with a link to the image.

## Layout

See `.kiro/steering/contracts.md` for how organs, routes and renderers are added and who owns which files, and `.kiro/specs/genesis/` for the requirements, design and tasks of this slice.

## License

See `LICENSE`.
