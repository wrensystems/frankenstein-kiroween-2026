# Frankenstein design language: the worktable by lamplight

Frankenstein is a correspondent, not a console. The screen is a collector's table at night. Paper exhibits lie on soot-dark wood under one warm lamp. A creature sits at the table with you.

## Use

```ts
// app entry
import "@fontsource/spectral/400.css";
import "@fontsource/spectral/500.css";
import "@fontsource/spectral/400-italic.css";
import "@fontsource/atkinson-hyperlegible-next/400.css";
import "@fontsource/atkinson-hyperlegible-next/700.css";
import "./client/theme/tokens.css";
import "./client/theme/base.css";
```

Set `data-theme="light" | "dark"` and `data-motion="reduce"` on `<html>` to override the system. Set them in an inline script before first paint to avoid a flash. Without them the system preference wins.

## Rules

1. **Four materials.** Soot ink (`--ink-*`), pale paper (`--paper-*`), copper (`--copper-*`), and nothing else loud. Verdigris means done or kept. Oxblood means failed. The spark yellow is for the instant of a discovery and nowhere else. Never use a raw palette colour in a component; use the semantic tokens (`--bg`, `--text`, `--accent`).
2. **Paper on a table.** An artifact is an `.exhibit`: a sheet with uneven corners and a warm shadow. Kept things get a stitched inner margin (`.exhibit--kept`). No grids of equal cards, no sidebar, no top bar of tabs.
3. **Thread is the one ornament.** Dashes are stitches: dividers (`.stitch-rule`), the "What can we do?" control (`.btn--quiet`), the creature's seam. Do not add other decoration.
4. **Two voices.** Spectral is for exhibit titles and the creature's marginalia (`.marginalia`, italic copper). Atkinson Hyperlegible Next is for everything the person reads or presses. Body text is never under 17px; 13px is for meta lines only.
5. **Status is never colour alone.** A chip carries a glyph and a word (`✓ Kept`, `◐ Working`, `… Waiting`, `✕ Failed`). The creature changes shape per state as well as motion.
6. **Motion is hand-made and optional.** Breathing, blinking, stitches being sewn. All of it stops under `prefers-reduced-motion` or `data-motion="reduce"`; durations become 0.01ms and `--motion-scale` becomes 0. Nothing may depend on motion to be understood.
7. **Touch and keyboard.** Targets are at least 44px. Focus is a two-ring outline (ink or paper inside, copper halo outside) so it shows on paper, ink and images. Forced-colours mode is handled.

## Tokens at a glance

| Group | Examples |
| --- | --- |
| Surface | `--bg`, `--bg-raised`, `--bg-sunken`, `--bg-lamp` |
| Text | `--text`, `--text-muted`, `--accent-text` |
| Line | `--line`, `--line-strong`, `--stitch` |
| Status | `--status-done`, `--status-working`, `--status-waiting`, `--status-failed` |
| Type | `--font-display`, `--font-body`, `--text-xs` to `--text-2xl`, `--measure` |
| Space | `--space-1` to `--space-9` (4px base), `--target-min` |
| Motion | `--dur-quick`, `--dur-base`, `--dur-slow`, `--dur-breath`, `--ease-settle`, `--ease-stitch` |
| Layout | `--encounter-width` (conversation column), `--exhibit-wide` (art and sky may break out) |

## Classes in base.css

`.exhibit`, `.exhibit--kept`, `.stitch-rule`, `.marginalia`, `.meta`, `.chip[data-status]`, `.btn`, `.btn--ghost`, `.btn--quiet`, `.field`, `.sr-only`, `.skip-link`.

## Creature

See `../creature/`. `<Creature state="idle|listening|thinking|waiting|speaking" />`. It reads colours from `--creature-*` tokens and ships with `creature.css`. Keep `showLabel` on unless the surrounding text already states what it is doing.
