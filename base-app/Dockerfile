# base-app production image. One Node process serves the built client (dist/)
# and the API on port 8787.
#
# Build context is apps/ (the npm workspace root), so the lockfile, .npmrc and
# the shared packages are all visible. From apps/:
#   docker build -f base-app/Dockerfile -t base-app .
#   docker run -p 8787:8787 --env-file base-app/.env base-app
#
# Pin the Node 24 LTS image by digest. Before updating, verify the multi-arch
# index against the official node registry and observe the 7-day quarantine
# unless a security exception is approved.

# The digest is the multi-arch image index, so it resolves on amd64 hosts (Railway) as well as arm64.
FROM node:24.24.0-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS base
WORKDIR /app

# deps: every workspace's manifest, then the full install (build needs devDeps).
FROM base AS deps
COPY .npmrc package.json package-lock.json ./
COPY packages/colors/package.json packages/colors/
COPY packages/ui/package.json packages/ui/
COPY packages/server/package.json packages/server/
COPY base-app/package.json base-app/
RUN npm ci

# build: the full source (filtered by apps/.dockerignore) plus the installed deps.
FROM deps AS build
COPY . .
RUN npm run build -w @glassyard/base-app

# runtime: production dependencies only, then the server and the built client.
FROM base AS runtime
ENV NODE_ENV=production \
    API_HOST=0.0.0.0 \
    ALLOW_NON_LOOPBACK=true \
    PUBLIC_HOSTS=localhost
COPY .npmrc package.json package-lock.json ./
COPY packages/colors/package.json packages/colors/
COPY packages/ui/package.json packages/ui/
COPY packages/server/package.json packages/server/
COPY base-app/package.json base-app/
RUN npm ci --omit=dev \
    && npm cache clean --force
# the server reads the email colours from @glassyard/colors (server/services/mail-templates.ts)
COPY --from=build /app/packages/colors/src ./packages/colors/src
# the server core (@glassyard/server: http, db, log, mail, storage) is imported at run time
COPY --from=build /app/packages/server/src ./packages/server/src
# glassyard-warm-compile-cache, run below
COPY --from=build /app/packages/ui/scripts/checks ./packages/ui/scripts/checks
COPY --from=build /app/base-app/server ./base-app/server
COPY --from=build /app/base-app/shared ./base-app/shared
COPY --from=build /app/base-app/lib ./base-app/lib
COPY --from=build /app/base-app/fixtures ./base-app/fixtures
COPY --from=build /app/base-app/dist ./base-app/dist

WORKDIR /app/base-app
# uploaded files (UPLOADS_DIR, default ./data/uploads): writable by the non-root user. Mount a
# volume here (on Railway, a Railway Volume at /app/base-app/data/uploads; Railway rejects a
# Dockerfile VOLUME), or the files go with the container.
RUN mkdir -p data/uploads /app/.compile-cache && chown -R node:node data /app/.compile-cache
USER node

# An app that sleeps when idle makes a visitor wait for its start, and about a third of that is Node
# compiling the server's modules: do it once, here. It never fails the build.
ENV NODE_COMPILE_CACHE=/app/.compile-cache \
    NODE_COMPILE_CACHE_PORTABLE=1
RUN node ../node_modules/@glassyard/ui/scripts/checks/warm-compile-cache.mjs
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.API_PORT || 8787) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"

CMD ["node", "server/main.ts"]
