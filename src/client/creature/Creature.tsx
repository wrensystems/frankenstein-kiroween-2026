import * as React from "react";
import "./creature.css";

/**
 * The creature: one original stitched silhouette. A tall, lopsided figure with a
 * hinged lid on its head, one round lens-eye and one narrow eye, a copper seam
 * down the body and two sewn-on patches.
 *
 * It is drawn as inline SVG so it takes colour from the theme tokens and needs
 * no image request. Each state changes the SHAPE of the figure (see creature.css),
 * so it reads the same with animation off. Motion is added only when the person
 * has not asked for reduced motion.
 */

export type CreatureState = "idle" | "listening" | "thinking" | "waiting" | "speaking";

export const CREATURE_STATES: readonly CreatureState[] = [
  "idle",
  "listening",
  "thinking",
  "waiting",
  "speaking",
];

const STATE_TEXT: Record<CreatureState, { word: string; glyph: string; description: string }> = {
  idle: { word: "Here", glyph: "\u25cb", description: "upright and watching" },
  listening: { word: "Listening", glyph: "\u25d6", description: "head tilted toward you, listening" },
  thinking: { word: "Thinking", glyph: "\u25d0", description: "lid lifted, a thread looping above its head while it thinks" },
  waiting: { word: "Waiting", glyph: "\u2026", description: "head lowered, waiting for you or for a result" },
  speaking: { word: "Speaking", glyph: "\u25cf", description: "leaning forward with its mouth open, speaking" },
};

export interface CreatureProps {
  /** What the creature is doing. Unknown values fall back to "idle". */
  state?: CreatureState;
  /** Show the visible state word next to a shape glyph. Default true. Keep it on wherever colour or posture alone would be the only cue. */
  showLabel?: boolean;
  /** Replace the generated accessible name, e.g. "Frankenstein is looking at your photo". */
  label?: string;
  className?: string;
}

export function Creature({
  state = "idle",
  showLabel = true,
  label,
  className,
}: CreatureProps): React.ReactElement {
  const current: CreatureState = STATE_TEXT[state] ? state : "idle";
  const text = STATE_TEXT[current];
  const accessibleName = label ?? `Frankenstein, ${text.description}`;

  return (
    <figure className={className ? `creature ${className}` : "creature"} data-state={current}>
      <svg
        className="creature__svg"
        viewBox="0 0 200 290"
        role="img"
        aria-label={accessibleName}
        focusable="false"
      >
        <ellipse className="c-shadow" cx="100" cy="280" rx="64" ry="6" />

        <g className="c-sway">
          <g className="c-breath">
            {/* body */}
            <path
              className="c-fill"
              d="M46 276 C44 224 38 192 54 170 C66 154 84 150 100 150 C118 150 136 154 148 172 C162 194 156 226 154 276 Z"
            />
            <path className="c-patch" d="M54 186 L84 178 L88 206 L58 214 Z" />
            <path className="c-patch-stitch" d="M59 189 L81 183 L84 202 L62 208 Z" />
            <path className="c-patch c-patch--paper" d="M112 214 L142 210 L144 244 L114 248 Z" />
            <path className="c-patch-stitch" d="M117 218 L138 215 L139 240 L119 243 Z" />
            <path
              className="c-seam"
              d="M100 152 C96 180 106 210 100 240 C98 256 100 266 100 276"
            />
            <path
              className="c-ticks"
              d="M94 166 L106 170 M95 188 L107 191 M96 210 L106 213 M95 232 L105 234 M95 254 L105 255"
            />
            <path className="c-thread" d="M58 214 C54 232 62 240 56 254" />

            {/* head */}
            <g className="c-head">
              <path
                className="c-fill"
                d="M72 154 C64 124 60 86 68 62 C74 44 90 38 106 38 C124 39 138 50 140 70 C144 96 140 128 130 154 Z"
              />
              <g className="c-lid">
                <path
                  className="c-fill"
                  d="M67 66 C70 48 88 37 106 37 C124 38 138 50 141 68 C128 62 112 66 100 64 C88 62 76 68 67 66 Z"
                />
                <path className="c-stitch" d="M69 67 C76 69 88 64 100 66 C112 68 128 63 140 69" />
              </g>

              <g className="c-eye-l">
                <circle className="c-eyeball" cx="88" cy="96" r="11" />
                <circle className="c-pupil" cx="88" cy="97" r="5" />
              </g>
              <g className="c-eye-r">
                <ellipse className="c-eyeball" cx="121" cy="94" rx="7" ry="4.5" />
                <circle className="c-pupil" cx="121" cy="94" r="2.5" />
              </g>
              <path className="c-brow" d="M108 80 L134 72" />

              <path className="c-mouth-seam" d="M84 128 Q100 134 124 124" />
              <path className="c-mouth-corners" d="M82 124 L82 133 M126 118 L126 129" />
              <ellipse className="c-mouth-open" cx="104" cy="128" rx="11" ry="5" />

              {/* state-only layers */}
              <g className="c-ear">
                <path d="M58 96 C52 102 52 112 58 118" />
                <path d="M52 90 C43 100 43 114 52 124" />
                <path d="M46 84 C33 98 33 116 46 130" />
              </g>
              <path className="c-coil" d="M106 36 C102 26 118 24 116 14 C114 6 102 8 104 16 C105 21 112 20 112 15" />
              <g className="c-dots">
                <circle className="c-dot" cx="150" cy="62" r="2.8" />
                <circle className="c-dot" cx="160" cy="62" r="2.8" />
                <circle className="c-dot" cx="170" cy="62" r="2.8" />
              </g>
              <g className="c-sound">
                <path d="M148 94 C154 100 154 110 148 116" />
                <path d="M154 88 C164 98 164 112 154 122" />
                <path d="M160 82 C174 96 174 114 160 128" />
              </g>
            </g>
          </g>
        </g>
      </svg>

      {showLabel ? (
        <figcaption className="creature__label" aria-live="polite">
          <span aria-hidden="true">{text.glyph}</span>
          <span>{text.word}</span>
        </figcaption>
      ) : null}
    </figure>
  );
}

export default Creature;
