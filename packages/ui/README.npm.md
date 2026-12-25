# @glassyard/ui

Accessible React components in two skins, each in light and dark: **enterprise**, which stays calm, and
**glass**, a real liquid glass material. Around 150 parts: an app shell, navigation, tables, forms,
sheets and dialogs, charts with a table view, and an AI assistant interface. Every component is
checked against WCAG 2.2 AA in all four themes.

[See it move](https://github.com/George-595/glassyard#readme) ·
[Every component](https://github.com/George-595/glassyard/blob/main/packages/ui/README.md) ·
MIT

## Install

```bash
npm install @glassyard/ui react react-dom
# or: pnpm add @glassyard/ui react react-dom
```

React 19.2 or later. The package is plain JavaScript with its own types and CSS: nothing to compile.

## Use

```tsx
import '@glassyard/ui/styles.css';
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, ThemeToggle, useTheme } from '@glassyard/ui';

export function App() {
  const { theme, toggleTheme, skin, setSkin } = useTheme();
  return (
    <div className="ui-app">
      <Card>
        <CardHeader>
          <CardTitle>
            Orders <Badge variant="success">Live</Badge>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <Button variant="primary">New order</Button>
          <Button onClick={() => setSkin(skin === 'glass' ? 'enterprise' : 'glass')}>Change skin</Button>
          <ThemeToggle theme={theme} onToggle={toggleTheme} />
        </CardContent>
      </Card>
    </div>
  );
}
```

`ui-app` gives the page its colour, type and backdrop. `useTheme()` reads and changes the skin and
the mode, and remembers them.

**Tailwind CSS 4:** in your own CSS, import the kit's source stylesheet in place of `styles.css` and of
`@import "tailwindcss"`, and say where your classes are:

```css
@import '@glassyard/ui/tailwind.css';
@source './';
```

Your classes can then use the kit's colour roles (`bg-surface`, `text-fg-muted`). They replace
Tailwind's stock palette, so `bg-red-500` does not exist.

**Fonts:** the kit asks for Geist and falls back to the system font. Load Geist yourself if you want it.

## Next.js

Import the stylesheet in `app/layout.tsx`. The components are marked as browser code, so a server
component can render them directly. Call hooks and helpers such as `useTheme` and `buttonVariants` from
your own `'use client'` files, and use `KpiTileSkeleton` rather than `KpiTile.Skeleton`.

The visitor's skin and mode are in a cookie. Read it on the server, so the first paint is already right:

```jsx
import '@glassyard/ui/styles.css';
import { ThemeSeedContext, themeFromCookie, themeOf } from '@glassyard/ui';
import { cookies } from 'next/headers';

export default async function RootLayout({ children }) {
  const theme = themeFromCookie((await cookies()).toString());
  return (
    <html lang="en" data-theme={themeOf(theme)} data-skin={theme.skin} suppressHydrationWarning>
      <body>
        <ThemeSeedContext value={theme}>{children}</ThemeSeedContext>
      </body>
    </html>
  );
}
```

## Also in the family

- `@glassyard/server`: typed actions that are your REST API and your MCP tools at once.
- `@glassyard/colors`: the colour roles on their own.

Parts adapted from other open source projects are credited in `THIRD_PARTY_NOTICES.md`.
