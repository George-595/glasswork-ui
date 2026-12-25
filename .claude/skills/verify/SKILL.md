---
name: verify
description: Check a change to the Glassyard kit or its base-app showcase by running the real app and using it as a person would (pages on a phone, the API with the dev login), from a fresh clone, cloud session or Mac, with test data only. Use before committing any behaviour change and before calling a job done; paste what you saw into the PR.
---

# Verify a change in the running app

The checks (`npm run verify`) prove the code; this proves the behaviour. Expected vs observed
goes in the PR.

## 1. Start it (about 30 s from a fresh clone)

```bash
node -v    # must be 24. In a cloud session without it: fetch node-v24.x-linux-x64.tar.xz from
           # nodejs.org, check SHASUMS256.txt, put bin/ first on PATH
npm ci
(nohup npm run dev > /tmp/app-dev.log 2>&1 &)    # http://127.0.0.1:5173, API on the same origin
until curl -s -o /dev/null --noproxy '*' http://127.0.0.1:5173/; do sleep 2; done
```

No `.env`: an in-memory database and the dev login `admin@example.test` / `adminpassword`.
The AI routes answer "not configured" without keys; never add real keys to test.

## 2. Go through the part that changed

- **Pages** at phone size, signed in:
  ```bash
  node .claude/skills/verify/shot.mjs admin@example.test /tmp/shots / /kit /table
  ```
  Look at every PNG; for visual work also check the other skin and dark mode on the page.
  On a Mac without Playwright, use a browser tool.
- **API:** sign in with a cookie jar, then call the routes the change touches
  (`base-app/server/routes/`; actions are `defineAction`s):
  ```bash
  J=/tmp/jar; O='origin: http://127.0.0.1:5173'
  curl -s --noproxy '*' -c $J -H "$O" -H 'content-type: application/json' \
    -d '{"email":"admin@example.test","password":"adminpassword"}' http://127.0.0.1:5173/api/auth/login
  ```

## 3. Try something that should fail

At least one per change: the route signed out (401 `unauthenticated`), as a role that may not
use it (403; the account's "View as" switches role), or bad input (400). Say what came back.

## 4. Report it

In the PR and the reply: the commands, the screenshots that show the change, the HTTP lines,
what you expected, what you saw, and what you could not check (real mail, a real AI provider,
Postgres or MySQL: `npm run test:db`). Stop the server: `pkill -f "server/main.ts"`.
