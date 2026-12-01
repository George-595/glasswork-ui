# Taste: the anti-slop defaults

Fourteen defaults for anything built with or inside this kit. They are **strong defaults, not
bans**: a well-made site can break most of them and still be great. What makes an interface
look machine-made is using all of these at once, everywhere, without a reason. So break one
only with a **stated reason**, in a code comment or the PR body beside the change.

| # | Default | Where the kit breaks it, and why |
|---|---|---|
| 1 | No Inter | |
| 2 | No Instrument Serif | |
| 3 | No Geist | **the kit's sans is Geist.** A kit-wide font change moves every app at once, so it is the owner's call, not a per-component one |
| 4 | No monospace | code, `Kbd`, menu shortcuts, error references, hex values and one-time codes. Figures (KPIs, deltas, meters, sliders, progress, gauges, times) use the sans with `tabular-nums` (1.0.18) |
| 5 | No em dash in copy | an empty table cell or chart value shows a dash |
| 6 | No pills | round-by-nature controls: switch, avatar, slider thumb, count badge |
| 7 | No borders all over the place | one edge per surface; never nest bordered surfaces |
| 8 | Don't animate stuff | motion that explains a change of state, always under `prefers-reduced-motion` |
| 9 | No complex line art | |
| 10 | No micro text under components | a hint that prevents an error. No uppercase eyebrow that repeats the title (base-app's Home dropped four, 1.0.18) |
| 11 | Two weights, Regular and Bold | the kit's two are 400 and 600 (its bold cut). Chart labels inside the plot follow the chart |
| 12 | At most 4 type sizes on a screen | the scale is 13, 15, 20 and 30 px (`--t-small`, `--t-body`, `--t-h2`, `--t-display`/`--t-h1`). Kept outside it, each for a reason: 16px inputs on touch screens (iOS zooms the page below 16px), 10px glyphs inside fixed boxes (avatar initials, count badges, the collapsed rail's labels) and chart tick labels |
| 13 | At most 2 colours and 3 shades | chart series colours and up/down green and red |
| 14 | No dividers | menus with groups of actions, toolbars |

## Open, kit-wide

These change how every app looks, so each waits for a decision with a before/after picture (the weights and the type scale were settled this way: two weights and four sizes, with the small uppercase labels turned into sentence case to fit):

- the sans (Geist) and the mono (Geist Mono);
- pill-shaped segmented controls and status badges in the top bar.

## How to check a screen

Take a screenshot and count: fonts, weights, sizes, colours, borders, pills and lines of small
text. Fix the extras, or write down why each one stays.

Credit: the list comes from a post on X by @amlinarev (Nov 2026), and the "great sites break
most of them" caveat from a reply by @AsanshayG.
