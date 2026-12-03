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

To return one habitat to its starting history, click the habitat name in the page header, then **Start over...**, then confirm.

Inference defaults to a labelled fixture that calls no model; type a subject and press **Museum search**.

## Live services

By default nothing but the two museum APIs is contacted. The language model, UnderSelf and Todoist are all stand-ins: UnderSelf and Todoist answer from fixtures (invented data, labelled **Simulated**), and nothing you approve is saved in a real account.

| Variable | What it does |
|---|---|
| `FRANKENSTEIN_INFERENCE` | `fixture` (default) or `openai`. |
| `OPENAI_API_KEY`, `FRANKENSTEIN_OPENAI_MODEL` | Both needed with `openai`; startup fails without them. A live model also needs a per-habitat spending grant (`POST /api/inference/grants`); there is no screen for that yet. |
| `FRANKENSTEIN_CONNECTORS` | `fixture` (default) or `http`. With `http`, UnderSelf and Todoist talk to the real services. |
| `FRANKENSTEIN_UNDERSELF_KEY` | UnderSelf connection key, read by `http` mode. |
| `FRANKENSTEIN_TODOIST_TOKEN` | Todoist access token, read by `http` mode. |
| `FRANKENSTEIN_TODOIST_PROJECT` | The one Todoist project tasks may be created in. |

Set them in the shell that runs `pnpm start`, then restart. The "What can we do?" sheet and each approval card show whether a faculty is Simulated or Live. Writes always ask you first.

## Sources

- The Metropolitan Museum of Art Collection API: Open Access data and public-domain images, CC0.
- Art Institute of Chicago API: data CC0. Its image server currently refuses embedded requests, so AIC records show their credit with a link to the image.

## Layout

See `.kiro/steering/contracts.md` for how organs, routes and renderers are added and who owns which files, and `.kiro/specs/genesis/` for the requirements, design and tasks of this slice.

## License

See `LICENSE`.
