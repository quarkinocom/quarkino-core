# Two stages: `build` compiles the application with the whole development tree
# and the toolchain, and `app`, the image that ships, holds only what runs.
# What an instance runs at run time is in `dependencies`: the Prisma CLI applies
# the migrations (`npx --no prisma migrate deploy`, docs/data-lifecycle.md), and
# tsx runs the operator scripts docs/production-checklist.md names (`npm run
# fiscal:audit`, `npm run privacy:discharge-erasures`, ...), which import the
# source. The server, the worker and the `quarkino` command are compiled
# (`node dist/...`) and need neither. The test runner, the linters and the type
# tooling do not travel. The compose bundle in deploy/compose runs it.
FROM node:26-trixie-slim AS build

WORKDIR /app

# openssl/ca-certificates for TLS (SMTP); python3/make/g++ are a safety
# net so argon2 can compile if a prebuilt binary isn't available for the platform.
# curl/xz-utils/unzip are for scripts/vendor/renderer.mjs (T62.5) — the slim
# image has none of the three.
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ openssl ca-certificates curl xz-utils unzip \
  && rm -rf /var/lib/apt/lists/*

# Install deps first (cached until package files change). NODE_ENV is left unset
# here on purpose so devDependencies (typescript, tsx) are installed for the
# build; the runtime NODE_ENV=production comes from the compose env_file.
#
# `npm ci` runs the root package's `prepare`, `node scripts/hooks/install.mjs`
# (M69 #1157), so that one file comes in with the package files: without it the
# install fails on a missing module. The hook sees no `.git` here and does
# nothing. `test/unit/release/dockerfile.test.ts` holds every file a root
# lifecycle script runs to a COPY above `npm ci`.
COPY package.json package-lock.json ./
COPY scripts/hooks/install.mjs scripts/hooks/install.mjs
RUN npm ci

# T62.5 (#316): the invoice renderer's pinned toolchain — Typst and Noto Naskh
# Arabic, sha256-verified, rebuilt from the pins rather than copied in (vendor/
# is in .dockerignore). The worker renders PDFs at runtime; without this every
# render job fails closed. pdftotext is NOT installed here — extraction is the
# test suite's instrument, not the runtime's.
#
# Above the source on purpose (#1299): the script holds its own pins and reads
# nothing else, so the two downloads are a layer every later build reuses. Below
# `COPY . .` they ran again, from the internet, on every source change.
COPY scripts/vendor/renderer.mjs scripts/vendor/renderer.mjs
RUN node scripts/vendor/renderer.mjs

# App source, then generate the Prisma client and compile TypeScript → dist.
# prisma.config.ts resolves env("DATABASE_URL") when the CLI loads it; `prisma
# generate` never connects, so a throwaway URL scoped to this RUN satisfies the
# config loader without baking anything into the image (real value arrives at
# runtime via the compose env_file).
COPY . .
RUN DATABASE_URL="postgresql://build:build@localhost:5432/build" \
  npx --no prisma generate && npm run build

# Only what runs. `npm prune --omit=dev` removes the development tree from the
# install above and keeps the native modules it built (argon2, sharp). What the
# image holds besides: the compiled code, the schema and migrations the CLI
# applies, the release policy `preflight` reads, the renderer's toolchain, and
# the source and scripts the operator scripts run from.
RUN npm prune --omit=dev --ignore-scripts

FROM node:26-trixie-slim AS app

WORKDIR /app

# openssl/ca-certificates for TLS (SMTP). No compiler: the native modules come
# from the build stage; curl/xz-utils/unzip were the renderer download's.
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY --from=build /app/package.json /app/package-lock.json /app/prisma.config.ts /app/release-policy.json ./
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/dist dist
COPY --from=build /app/src src
COPY --from=build /app/scripts scripts
COPY --from=build /app/tsconfig.json ./
COPY --from=build /app/prisma prisma
COPY --from=build /app/vendor vendor
COPY --from=build /app/docker docker

# The API, the worker and the jobs run as `node`, which owns the three places it writes:
# a fresh media volume (a named volume takes the owner of the directory it is
# mounted over), the local media default, and the CLI's cache. Everything else,
# the code included, it can only read. `docker/entrypoint.sh` says why the
# container itself starts as root.
ENV QUARKINO_RUN_AS=node
RUN install -d -o node -g node /var/lib/quarkino/media /app/var/media /app/node_modules/.cache

# M74 T74.4 (D-005 §3, §7): what this image is, as the image's environment and
# its OCI labels. Below the last expensive layer on purpose: a rebuild that
# changes only these values reuses every layer above. A build that is not a
# release (a local checkout, `edge`) is 0.0.0-development.
# `scripts/release/image.ts` passes the three for every CI build.
ARG QUARKINO_VERSION=0.0.0-development
ARG QUARKINO_COMMIT=unknown
ARG QUARKINO_BUILD_DATE=unknown
ENV QUARKINO_VERSION=$QUARKINO_VERSION \
  QUARKINO_COMMIT=$QUARKINO_COMMIT \
  QUARKINO_BUILD_DATE=$QUARKINO_BUILD_DATE
LABEL org.opencontainers.image.version=$QUARKINO_VERSION \
  org.opencontainers.image.revision=$QUARKINO_COMMIT \
  org.opencontainers.image.created=$QUARKINO_BUILD_DATE

EXPOSE 4000

# Basic liveness probe using Node's global fetch (no curl in the slim image).
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/app/docker/entrypoint.sh"]
CMD ["node", "dist/server.js"]
