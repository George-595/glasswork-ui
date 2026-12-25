# Changelog

What changed for someone who installs Glassyard, newest first. A change your app must act on is marked **Breaking**,
with the fix. `glassyard`, `@glassyard/ui`, `@glassyard/server` and `@glassyard/colors` share one version.

## 1.3.0

- On a phone, the page no longer scrolls behind the open `AppShell` menu, and opening or closing the menu no longer moves it.
- An iPhone no longer zooms in when you tap into `CommandPalette`, `MultiSelect`, `TagInput`, `OtpField`, `Keypad`,
  `TimeField`, the text box of `ColourPicker` or a `seaGlass` `Composer`: their text is 16px on a touch screen.
- `lockPageScroll()` is now exported, for your own full-screen layer. It stops the page behind it, on an iPhone too,
  and returns the function that lets it go.

## 1.2.2

- On an iPhone or iPad, a `Sheet`, `SnapDrawer` or `CommandPalette` opened far down a long page now holds the page
  behind it still, as a `Dialog` has since 1.2.1. They used the page lock that could put a dialog off the screen.

## 1.2.1

- On an iPhone or iPad, a dialog opened far down a long page could appear at the top of the page, off the screen.
  While a dialog is open the page behind is now held where it was, and its scroll position comes back on close.
- In WebKit (Safari's engine), a dialog could shrink to its title and hide what was in it. It is now as tall as its content.

## 1.2.0

**One install.** `npm install glassyard` brings in the components and the server together. Import the part you
need (`glassyard/ui`, `glassyard/server/db`). The separate packages stay, and nothing you have needs to change.

**Databases**

- If `pg` or `mysql2` is missing, the error now says which one to install.
- `mysql://` addresses on your own machine work with a new MySQL 8 server. The latest `mysql2` refused them.
- On Postgres, `COUNT(*)` and `BIGINT` columns come back as numbers, as they always did on SQLite and MySQL. A
  value too large to be exact is still text.
- On Postgres, `true` and `false` can be saved in a 0/1 column. They are sent as 1 and 0, as on the other two.

  If your app runs on Postgres, look for two things: code that compares a count with text (`=== '5'`), and code that
  saves `true` into a text or JSON column, which now stores `1`. For those, send `'true'` or `JSON.stringify(value)`.
- The `@glassyard/server` guide has a database section: what to install, a first table, and what differs.

**Limits**

- Every limit per address now counts an IPv6 /64 block as one visitor: the site shield, sign-in, password
  reset and invitation links, and the agent sign-in. A home holds at least one such block, and changing
  address inside it used to start a new count. People who share a block, such as an office, share its
  limits, as they already do on one IPv4 address. The audit log and the session list still keep the address itself.
- New in `@glassyard/server/limits`: `visitorKey(address)`, the same key for an app's own limits.

## 1.1.0

Glasswork UI is now Glassyard, open source under the MIT licence.

- **Breaking**: `@apps/ui`, `@apps/server` and `@apps/colors` are now `@glassyard/ui`, `@glassyard/server` and
  `@glassyard/colors`. Every `glasswork-*` command is `glassyard-*`, and `glasswork-checks.json` is
  `glassyard-checks.json`. Nothing else in the code changed. An app that installs from
  `releases/` also changes the address: `glasswork-ui` to `glassyard`, and `apps-ui-` to `glassyard-ui-`.
- The packages can be published to npm as compiled JavaScript with types and finished CSS, for plain CSS,
  Tailwind CSS 4, Vite and Next.js.

## Before 1.1.0

The 1.0 versions were never on npm. Their notes are in [`docs/CHANGELOG-1.0.md`](docs/CHANGELOG-1.0.md).
