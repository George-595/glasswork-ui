# Icons

The kit's icons are `packages/ui/src/icons/Icon.tsx`. Most follow Lucide (ISC, see
`packages/ui/THIRD_PARTY_NOTICES.md`); icons Lucide does not have, or where its nearest match
said the wrong thing, are drawn for the kit with the `draw-icons` skill (my-toolkit). This file
holds the rules a new icon must follow.

## Origin

Lucide's outline look, kept so drawn icons sit beside the ported ones: even strokes, round
caps and joins, rounded corners, true proportions, no ornament, one tone.

## Rules (viewBox units)

- Canvas `0 0 24 24`; live area 2–22 (keyshapes reach 2.5–21.5; circles r 9.5–10).
- Stroke 2, `stroke-linecap="round"`, `stroke-linejoin="round"`, `fill="none"` on the root.
- Corners: rx 2 on large containers, 1–1.5 on small parts.
- Colour: `currentColor` only. Solid parts (a dot that is a data point) set
  `fill="currentColor"` on themselves; a 1px-radius dot with the 2px stroke reads at 16px.
- Gaps: at least 2 units between separate parts (1.25px at 16px).
- Detail: two or three parts per icon at most; shown at 16px in nav, 20px on cards.

## Sizes

One drawing for every size (16 default, 20 on hub cards).

## Decisions

- Drawn, not ported (1 Dec 2026): `globe` (was `shield` for Sites), `receipt` (was `tag` for
  Bills), `briefcase` (was `package` for Studio), `shapes` (was `panel-left` for the Kit),
  `frontier` (was `chart` for the Strategy Frontier), `candlestick` (was `table` for Trading),
  `trade` (was `zap` for the Kraken trader), `box-in` / `box-out` (were `arrow-down` /
  `arrow-up` for scanning stock in and out), `tablet` (was `monitor` for wall tablets).
- `trade` replaced a coin pair, which at 16px read as a CD. `box-in`/`box-out` replaced an
  in-tray, which read as the existing `download`.
- Brand marks (GitHub) are not redrawn: a redrawn logo reads as fake.

## Neighbors

Render new icons beside `home`, `search` and `chart`.
