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

The database lives outside the repository: `%LOCALAPPDATA%\frankenstein` on Windows, `~/.local/share/frankenstein` elsewhere, or `FRANKENSTEIN_DATA_DIR`. Use **Reset habitat** in the page to return a habitat to its starting history.

Inference defaults to a labelled fixture that calls no model; type a subject and press **Museum search**.

## Sources

- The Metropolitan Museum of Art Collection API: Open Access data and public-domain images, CC0.
- Art Institute of Chicago API: data CC0. Its image server currently refuses embedded requests, so AIC records show their credit with a link to the image.

## Layout

See `.kiro/steering/contracts.md` for how organs, routes and renderers are added and who owns which files, and `.kiro/specs/genesis/` for the requirements, design and tasks of this slice.

## License

See `LICENSE`.
