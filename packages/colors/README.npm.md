# @glassyard/colors

Colours named by their job, not their hue: `surface`, `fg-muted`, `primary`, `danger`. Each role has a
value in four themes (enterprise and glass, light and dark), and every text and background pair is
checked for contrast. `@glassyard/ui` already includes it; install it alone to use only the colours.

```bash
npm install @glassyard/colors
# or: pnpm add @glassyard/colors
```

```ts
import '@glassyard/colors/colors.css';
import { cssVar } from '@glassyard/colors';

const line = cssVar('chart-1'); // 'var(--chart-1)', right in every theme
```

With Tailwind CSS 4, also import `@glassyard/colors/theme.css` in your CSS: every role becomes a class
(`bg-surface`, `text-fg-muted`). Set `data-theme="dark"` or `data-skin="glass"` on `<html>` to switch.

[Every role](https://github.com/George-595/glassyard/blob/main/packages/colors/README.md) · MIT
