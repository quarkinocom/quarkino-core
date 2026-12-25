<div align="center">

# Quarkino Core

**The open-source backend for content, commerce and accounts, built so that people _and AI coding agents_ can extend it without breaking it.**

[Website](https://quarkino.com) · [Handbook](docs/handbook/README.md) · [User journeys](docs/journeys/README.md) · [Admin panel guide](docs/admin-panel/README.md) · [Contributing](CONTRIBUTING.md)

[![CI](https://github.com/quarkinocom/quarkino-core/actions/workflows/ci.yml/badge.svg)](https://github.com/quarkinocom/quarkino-core/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/quarkinocom/quarkino-core?include_prereleases&sort=semver)](https://github.com/quarkinocom/quarkino-core/releases)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
![Node.js 26](https://img.shields.io/badge/node-26-339933.svg)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6.svg)

</div>

---

## Why Quarkino Core

- **One core, many products.** A white-label kernel (accounts, sign-in, roles, settings, media, notifications) with modules you switch on per instance: a content engine, a shop, payments, a wallet, engagement and chat bots.
- **895 documented operations.** Every endpoint is described in OpenAPI, told as part of a [user journey](docs/journeys/README.md), and covered by tests against a real PostgreSQL and Redis.
- **Guards, not good intentions.** A 21-step gate (`npm run gate`) with registries that fail the build when a new table forgets its privacy class, its tenant scope, its retention rule or its audit trail. That is what makes it safe to hand to a coding agent: a mistake goes red instead of shipping.
- **Agent-ready.** The repository carries its own working instructions ([`AGENTS.md`](AGENTS.md)) and skills (`.claude/skills/`) that an agent reads before it writes a line.
- **Built for real operations.** Signed releases, install, upgrade and rollback tested on every release, scheduled backups, multilingual from day one (English and Persian built in).

## Quick look

```bash
git clone https://github.com/quarkinocom/quarkino-core.git && cd quarkino-core
nvm use                       # the pinned Node.js
docker compose up -d          # PostgreSQL + Redis for development
npm ci && npm run bootstrap:secrets
npm run prisma:generate && npm run prisma:deploy && npm run prisma:seed
npm run dev                   # http://localhost:4000, API reference at /docs
```

Container images are published to `ghcr.io/quarkinocom/quarkino-core` (mirrored on Docker Hub), signed, from the first release, `1.0.0-rc.1`; until it is out, build the image from the `Dockerfile`. The full setup is under [Getting started](#getting-started).

## Built with Quarkino?

You are free to use Quarkino Core in any project, commercial or not, under the [Apache License 2.0](LICENSE). If you build a product on it, we would love a "Built with [Quarkino](https://quarkino.com)" line in your product or its documentation. It is not required; it helps the project grow.

---

## Overview

A Fastify + Prisma + PostgreSQL backend for building products on: a **kernel** (accounts and
sign-in, roles and capabilities, settings, notifications, media, the admin API) and **modules** an
instance switches on — content, commerce, payments, the wallet, engagement, chat bots. It is
**white-labelled**: one codebase, many instances, each configured from its admin panel. A product
that needs more adds **modules of its own** in a fork of this repository that edits none of the
core's files ([the project handbook](docs/handbook/README.md)). It serves web front ends, mobile
apps and an admin panel over HTTP and WebSocket; it renders nothing itself.

Two processes, and the split is a rule rather than a convenience:

- **API server** (`src/server.ts`) — answers HTTP requests, and only work that fits inside
  one request.
- **Worker** (`src/worker.ts`) — BullMQ jobs: everything slow, retryable, or scheduled.

Interactive API reference (OpenAPI/Swagger) is served by the running API at **`/docs`**.

**Building a product on this core?** Start at the [project handbook](docs/handbook/README.md): what
to read in which order, what in the tree is yours, and what a project may rely on.

### What is NOT in this repository

- **Any client's delivery.** A client instance is a separate repository with its own
  secrets, branding and deployment; nothing here is specific to one, and nothing
  client-specific should ever be committed here. If you are looking for a particular
  customer's configuration, you are in the wrong repository.
- **The frontend.** The web front ends, the apps and the admin panel are separate applications; this
  repository serves them JSON and owns no templates.
- **Per-module documentation.** It lives in `docs/` — see [Where the documentation
  is](#where-the-documentation-is) — and is not restated here.

---

## Tech stack

- **Runtime:** Node.js ≥ 24 (ESM), TypeScript
- **Framework:** Fastify 5 (`@fastify/*`: env, cookie, jwt, cors, helmet, rate-limit, swagger)
- **Database:** PostgreSQL via **Prisma 7** (rust-free client + `@prisma/adapter-pg`)
- **Queue / cache:** Redis + **BullMQ**
- **Email:** React Email + Nodemailer (SMTP), CID-embedded logo
- **Auth:** JWT in HttpOnly cookies for browsers, in the body for apps (people: a one-time code by email or SMS, Google; operators: password via **argon2id**, two-factor, passkeys)
- **Tests:** Vitest against a dedicated test database

---

## Architecture

Strict layered structure — each layer only talks to the one below it:

```
routes → controllers → services → repositories → Prisma (src/database/prisma.ts)
```

- External integrations live in `src/lib/*` (email, queues, Google token verification) behind small facades.
- Cross-cutting concerns are Fastify plugins in `src/plugins/*` (env loads first).

**Golden rules**

- **Only repositories touch Prisma** — services stay persistence-agnostic.
- **Slow or retryable work goes to the worker** via BullMQ, never inline in an HTTP request.
- **A browser's session travels in HttpOnly cookies**, never a token its scripts can read; an app asks for its tokens in the body (`X-Session-Transport: token`).

---

## What it does

The kernel, the modules and the platform they sit on. Each line is a pointer, not a description — the
per-area documents in `docs/` are the account, and the endpoint inventory below is the only
list that cannot go stale.

| Area                     | What it covers                                                                                                                                                          |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Content engine**       | content types, reusable fields, entries, blocks and page composition, taxonomy term trees, relations and parent inheritance, spec tables                                |
| **Editorial workflow**   | drafts, scheduled publish/unpublish, version history with rollback, signed preview tokens, ISR revalidation webhooks                                                    |
| **Commerce engine**      | catalogue and pricing, cart and checkout, orders and the order desk, refunds, coupons, shipping, inventory and its append-only stock ledger, invoicing                  |
| **Search**               | PostgreSQL full-text over entries and terms — weighted, trigger-maintained vectors, no extra infrastructure                                                             |
| **Media**                | uploads, albums, admin-editable MIME policies, access-gated and single-use download links                                                                               |
| **Identity & access**    | a one-time code by email or SMS, Google sign-in, admin password auth, roles and fine-grained capabilities, organisations and scoping, impersonation with an audit trail |
| **Account security**     | TOTP and WebAuthn second factors, recovery codes, login history, device trust, step-up re-authentication                                                                |
| **Notifications**        | a registry of events, per-recipient preferences, templates per channel and locale, email, SMS, push and in-app delivery with a delivery log, broadcasts                 |
| **Wallet & payments**    | a ledger wallet per person, charges and top-ups, payment gateways behind a slot, offline payments with review                                                           |
| **Real time & webhooks** | a WebSocket channel per person and per topic, outbound webhooks signed per endpoint                                                                                     |
| **Projects**             | a fork's own modules, tables, routes and settings, held by `npm run project:gate`; its own pipeline, image and version                                                  |
| **Back-office platform** | capability-filtered navigation, global admin search, saved views, bulk actions, dashboard widgets — each self-registering                                               |
| **White-labelling**      | a feature registry with dependency integrity, per-instance branding and settings, per-instance secret provisioning                                                      |
| **Internationalisation** | negotiated per request, `en` + `fa` today, translated content and translated reference data                                                                             |
| **Reporting**            | sales, inventory and engagement reports over the same data, with a query budget                                                                                         |
| **Privacy**              | every model classified as personal or not, retention policies, export and erasure                                                                                       |

Several of these are **optional per instance**: a feature switched off in the panel
disappears from the whole surface — its routes 404, and it is dropped from navigation,
search, saved views, bulk actions and widgets.

### The API surface

**`docs/endpoints/INVENTORY.md`** is generated from the routes and is the authoritative
list — every endpoint, its scenarios, its tests and its measured p95. A running instance
serves the same thing as OpenAPI at `/docs`.

Broadly: `/auth`, `/me/*` and `/config` are a signed-in person's; `/content`, `/search`,
`/taxonomies`, `/forms` and `/newsletter` are public reads and public writes; everything
under `/admin` is the back-office and is capability-gated. `/health` is for the load
balancer.

## Where the documentation is

| Where                           | What                                                                                            |
| ------------------------------- | ----------------------------------------------------------------------------------------------- |
| `docs/handbook/README.md`       | building a project on the core: start here                                                      |
| `docs/modules.md`               | what a module is, and how to add one                                                            |
| `docs/helpdesk-operator-api.md` | the helpdesk's operator API, for anyone building an operator client                             |
| `docs/extension-points.md`      | where a module plugs into the core (generated)                                                  |
| `docs/milestones/`              | one document per milestone: the breakdown, the decisions taken, and why                         |
| `docs/endpoints/INVENTORY.md`   | the generated per-endpoint QA matrix                                                            |
| `docs/ISSUES.md`                | a generated mirror of the issue tracker                                                         |
| `docs/mr/`                      | the description of every merge request, written as the work was done                            |
| `deploy/compose/`               | the compose bundle an instance runs, and the five commands that install, upgrade and back it up |
| `docs/install.md`               | installing an instance                                                                          |
| `docs/upgrade.md`               | upgrading an instance, and going back                                                           |
| `docs/support-policy.md`        | which releases receive fixes, deprecation, and security fixes                                   |
| `docs/production-checklist.md`  | what must be true before an instance takes real traffic                                         |
| `.claude/skills/`               | the house rules the codebase is held to — code standards, testing, i18n, the response contract  |
| `tools/project-mcp/`            | a local knowledge server over all of the above                                                  |

---

## Prerequisites

- **Node.js 26.** Pinned in `.nvmrc`; `nvm use` in the checkout picks it up. Your shell
  default is very likely older, and the failure it produces is not obviously about Node —
  so do this first rather than when something breaks.
- **Docker**, for local PostgreSQL and Redis. Your own instances work equally well; the
  compose file exists so you do not have to have opinions about either.

## Getting started

From a clean checkout to a passing test suite. Every step below has been run in that
order from a fresh clone.

```bash
# 1. Node — the pinned version, not the shell default
nvm use

# 2. PostgreSQL + Redis
docker compose up -d

# 3. Dependencies
npm ci

# 4. Environment
cp .env.example .env

# 5. Secrets — generated, not invented by you
npm run bootstrap:secrets

# 6. Prisma client + schema
npm run prisma:generate
npm run prisma:deploy       # `prisma migrate deploy`: applies pending migrations, never resets

# 7. Install: bootstrap (ADMIN_EMAIL) and the four first-party recipes, the dev profile
npm run prisma:seed

# 8. Prove it
npm test
```

Step 5 is not optional and it comes **before** the install: the install seals the
database-stored secrets with `ENCRYPTION_KEY`, and without it the install stops partway with
`ENCRYPTION_KEY is not set`. It names the phase that failed, but bootstrap may already have
created the owner and printed a generated password, which makes it look like a late problem rather
than a missing step. What each data command does is in
[`docs/data-lifecycle.md`](docs/data-lifecycle.md).

### The ports are remapped

`docker-compose.yml` publishes PostgreSQL on **5435** and Redis on **6385**, not on 5432
and 6379, to keep this stack off the ports another project on your machine has already taken, and
`.env.example` points at those two. Where they are taken too (a second checkout, a project's fork
beside the core), set `DEV_POSTGRES_PORT` and `DEV_REDIS_PORT` in `.env`, and the ports of
`DATABASE_URL` and `REDIS_URL` with them: Compose reads the same `.env`. Until 2.0.0 the example
carried 5432 and 6379, and a `.env` copied from it migrated whatever PostgreSQL answered on 5432.

Everything else in `.env.example` starts usable. The secrets are **generated** rather than
invented by you — step 5 fills in `JWT_SECRET`, `COOKIE_SECRET`, `OTP_PEPPER` and
`ENCRYPTION_KEY` if they are absent, never overwrites one that is set, and deliberately **refuses
to rotate `ENCRYPTION_KEY`**, because rotating it silently would make every encrypted row
unreadable. Rotating one of the others is `npm run bootstrap:secrets -- --rotate <KEY>`; read
`docs/runbooks/rotate-secrets.md` first, because each rotation ends something.
SMTP and Google credentials are only needed by the features that use them; the suite is not
one of them.

## Running (development)

Two processes, each in its own terminal:

```bash
npm run dev       # API server (tsx watch) — http://localhost:4000
npm run worker    # BullMQ worker — email, notifications, scheduled sweeps, exports
```

The API refuses to do the worker's job: nothing slow, retryable or scheduled runs inside a
request. If a feature seems not to work with only `npm run dev` running, the worker is the
first thing to check.

## The gate

```bash
TEST_WORKERS=5 npm run gate > /tmp/gate.log 2>&1; echo "EXIT=$?"
npm run gate -- --list       # the commands, and where each one runs
```

The commands are listed by `npm run gate -- --list`, each with where it runs and why. The list is
`scripts/gate/definition.ts`; nothing else spells it out.
`test/unit/gate-definition.test.ts` fails if `.gitlab-ci.yml` and the definition disagree in
either direction, and if any document here starts spelling the commands out again.

`npm run gate` prints each step's exit code and ends by naming the ones that failed.

**`format:check` is the asymmetry worth remembering.** CI does not run it, so a formatting
problem never turns up there and is entirely yours to catch locally. The generated-artefact
checks go the other way — CI runs them in shard 1, and each one names the command that
regenerates its file.

Do not pipe any of them. `… | tail -1` replaces the command's exit code with `tail`'s,
which is always 0, and throws away everything but the last line of a multi-line report.
Read the exit code rather than the summary line: Vitest exits non-zero for an unhandled
error even when every test passed, and that exit code is then the only symptom.

Tests use their own `quarkino_core_test` database, migrated by the test setup, and never
touch your development data.

### Running less than all of it, locally

```bash
npm run test:impacted              # the tests your working tree can affect
npm run test:impacted -- --base origin/main   # ...that your branch can affect
```

It walks the import graph from every test file and runs the ones that can reach
something you changed. **It is a local convenience and not a verification.** Two things
make it safe to use and unsafe to rely on:

- It **over-selects on purpose.** Change a shared utility, a plugin, the i18n catalogue,
  `authz`, a test helper, the schema or a migration and it gives up and runs everything,
  naming the file that made it give up. Over-selecting costs minutes; under-selecting
  reports green over tests that never ran.
- It **always prints what it skipped**, and how many. A selection tool that is quiet about
  its own scope is how a false green becomes trusted.

**CI runs the whole suite and always will** — that is deliberate, not a phase to be
finished later. Run `npm test` before you push.

### Sharding the suite

By default the suite runs across several worker processes at once. Each worker gets its **own clone** of
the test database (`quarkino_core_test_w1`, `_w2`, …) and its **own Redis logical DB**, so files
can run in parallel without truncating each other's tables or reading each other's cache keys. The clones
come from a `_tpl` template that is migrated once per run, so adding workers costs a file copy, not
another migration.

```bash
npm test                  # sharded (default: half the cores, max 6)
TEST_WORKERS=8 npm test   # more parallelism (capped at 15 — one Redis logical DB each)
TEST_WORKERS=1 npm test   # single database, files in sequence — use this to reproduce a flake
```

`DATABASE_POOL_MAX` caps a process's Postgres pool; the sharded suite sets it to 5 per worker so N workers
stay well inside `max_connections`. Because files now run concurrently, **no test may depend on another
file having run first** — `test/harness/worker-isolation.test.ts` proves the boundaries hold.

### Generating volume data

`npm run dummy` fills a database with realistic data for performance work. It is **not** part of
the install (`npm run data:install`), which writes only reference data, the first accounts, and
the recipes asked for.

```bash
npm run dummy -- --model entry --count 10000 --seed 42   # one model
npm run dummy -- --profile large --locale fa             # a coherent graph, in Persian
npm run dummy -- --clean                                 # remove exactly what it created
```

Same `--seed`, same data — that is what makes two benchmark runs comparable. Factories live in
`prisma/factories/` and never reach `dist`.

It refuses to run with `NODE_ENV=production`, and refuses any database whose name is not obviously
disposable (`*_dev`, `*_test`, `*_perf`, `*_dummy`, `qc_wt*`) unless you pass `--force`. Every generated
row is tagged, so `--clean` can only ever match rows the generator made —
`test/integration/dummy-generator.test.ts` proves real rows survive it.

---

## Response contract

Every failing request returns one envelope: `{ error: { code, message, details? } }` — a stable machine
`code` (from the registry in `src/i18n/error-codes.ts`), a human `message` **localized** through the
i18n catalog (`src/i18n/message-catalog.ts`), and optional `details` (field-level validation errors
under `details.fields`, whose keys stay stable while values localize). Services just `throw` typed
`AppError`s carrying a `messageKey` (`src/utils/app-error.ts`); `src/plugins/errorHandler.plugin.ts` is
the only place that shapes the wire response. No user-facing string is hardcoded — a global guard test
(`test/integration/i18n-batch-d.test.ts`) fails the build if any `AppError` is ever constructed with a
positional string literal, and the `en-XA` pseudo-locale makes any remaining leak visible in QA.

## Internationalization (i18n)

Every response is localized. The language is **negotiated per request**, most-specific first:
`?locale=` query → `Accept-Language` header (RFC 7231 q-values) → the authenticated user's stored
`preferredLocale` (admins: `panelLocale`) → the instance default. Unknown/disabled locales fall back to
the default — never a 500. Every response carries `Content-Language` + `Vary: Accept-Language`.

- **Catalog** — domain-split `src/i18n/messages/{en,fa}/*` merged per locale; `en` is the authoring
  baseline and a parity test guarantees `fa` has the identical key set. Keys are `domain.reason`;
  `{param}` placeholders interpolate injection-safely.
- **Locales** — `en` (default) + `fa` (RTL) ship today; adding one = drop a translation file + enable it
  under the developer-gated `locales` settings group. `en-XA` is a dev/test-only **pseudo-locale**
  (`Bad request. → [!!Ḃàđ řéqûéšt.!!]`) — a QA pass in it makes any un-keyed string obvious.
- **User/admin** — `preferredLocale` (site) + `panelLocale` (admin panel) per account; captured at
  sign-up from the request locale; surfaced on `/me` and `/admin/auth/me` alongside `effectiveLocale`
  and text `direction`.
- **Notifications** — templates are per-`(event, channel, audience, locale)` with a
  requested → default → any fallback; `notify()` renders in the recipient's send-time locale (explicit
  `options.locale` for sign-up mail, else stored preference, else the `i18n_ops_locale` setting).
- **Content & data** — two engines. **Sisterhood** (row-per-locale, linked by `translationGroupId`)
  for whole `Entry` pages; a **generic mapping store** (the `Translation` table, keyed by entity type,
  entity id, field and locale) for small-model labels (taxonomy/term, spec form/group/key + option labels,
  content-type, form + ack copy, coupon, shipping, setting). Adding a translatable field is one
  `TRANSLATABLE` registry line — never a migration — and adding a language is data-only. Reads hydrate
  via a **batched loader** (no N+1) with attribute-level fallback (requested → default → base, never
  blank). **Whole-page content does NOT fall back across locales (D2):** a missing-locale entry is
  `404` + `error.details.availableLocales` (the frontend decides), never another language's body. Every
  listable/single-gettable resource carries a stable, title-derived **`urlEncode`** url-key (frozen
  after publish, D5) with `GET /content/:type/by-url/:urlEncode`. One **unified admin surface** —
  `GET/PUT /admin/i18n/translatable/:entityType/:id` + `GET /admin/i18n/coverage` — translates any
  registered model (default-deny capability per entityType) and reports per-locale completeness (also an
  `i18n.coverage` dashboard widget). The seed ships bilingual (fa sisters + fa reference labels). An
  opt-in ops alert (`content.published.missing_default_locale`, default off) flags publishing a
  non-default language without its canonical sister.

## Endpoint QA & performance

```bash
npm run gen:inventory   # OpenAPI → docs/endpoints/INVENTORY.md + endpoints.graph.yaml/.mmd (merge-preserves hand annotations)
npm run perf:seed       # inflate a realistic dataset for benchmarking
npm run perf:bench -- --id "GET /auth/me" --path /auth/me --tier 2 --as-user me@x.test  # autocannon p50/p95/p99 → docs/endpoints/perf/
npm run perf:bench:all -- --base http://127.0.0.1:4517 --tier 1 --only-missing  # the manifest, one endpoint at a time
```

- `docs/endpoints/INVENTORY.md` — the per-endpoint QA matrix (scenarios, tests, status, measured p95), sorted infra→back-office.
- `docs/endpoints/scenarios/**` — per-endpoint scenario docs; `test/endpoint/**` — the per-endpoint test suite.
- Perf policy + targets live in the `performance-budget` skill; measure with the real harness, not vitest timings.
- Which endpoints owe a latency record, the targets, and how to run the batch against a disposable database:
  `docs/performance-budget.md` → _Latency: who waits_ (#1134).

---

## Deployment

An instance runs as the compose bundle in **[`deploy/compose/`](deploy/compose/README.md)**:
the API, the worker, Postgres and Redis, and the commands that install, upgrade and back it up,
from a registry image, behind a reverse proxy with TLS. **[`docs/install.md`](docs/install.md)**
installs one, the stage included, **[`docs/upgrade.md`](docs/upgrade.md)** upgrades it, and
**[`docs/support-policy.md`](docs/support-policy.md)** says which releases receive fixes.

**The core's stage instance** runs as a Dokploy stack (**[`deploy/dokploy/`](deploy/dokploy/README.md)**)
on the default branch's image, with the demonstration data. Why there is one, and what a test
suite cannot stand in for, is in
**[`docs/milestones/stage-environment-decision.md`](docs/milestones/stage-environment-decision.md)** (#529).

- `Dockerfile` — single Node 26 image that runs the server, the worker and the `quarkino` command.
- `deploy/compose/docker-compose.yml` — an instance; `docker-compose.stage.yml` beside it, the stage's override.
- `docker-compose.yml` — local Postgres + Redis only (development).

---

## Conventions

- **Layered architecture** (above) — only repositories touch Prisma.
- **Commits:** Conventional Commits (`feat(scope): …`, `fix(scope): …`). Work on a feature branch and open a merge request — do not commit directly to `main`.
- **Config:** all runtime config via environment variables (validated at boot by `@fastify/env`); secrets never committed (`.env` is gitignored).

## Where to look

Enough of a map to know which directory answers your question. It is not a file listing —
`src/services` alone has more subdirectories than this whole section has lines.

```
src/
  server.ts        the API process           worker.ts   the job process
  app.ts           builds the Fastify app — every route and plugin is registered here
  plugins/         cross-cutting concerns: env (first), auth, cors, security,
                   rate limiting, swagger, the error handler
  routes/          HTTP routes and their schemas; routes/admin/* is the back-office
  controllers/     request/response glue, and nothing else
  services/        the business logic, one directory per domain — this is where the
                   answer usually is, and where a feature is registered
  repositories/    the ONLY layer that talks to Prisma
  models/          JSON schemas and the DTO types the routes validate against
  lib/             external things behind small facades: email, queue, cache, storage
  i18n/            the message catalogues and the error-code registry
  database/        the Prisma client singleton
  config/          the environment schema, constants, log redaction
prisma/            schema/ (split by owner, D-004), migrations/, factories/
test/              unit/, integration/, endpoint/, harness/, performance/, helpers/
docs/              see "Where the documentation is" above
scripts/           generators and one-off maintenance; scripts/gitlab/* talks to the tracker
```

Two directories deserve a note because they are not what their names suggest:

- **`test/endpoint/_meta/`** holds structural tests — tests about the other tests. They
  are fail-closed registries: add a route without a scope, a model without a privacy
  classification, or a queue without a double, and one of them fails naming the omission.
- **`test/harness/`** tests the test harness itself: the reset, the worker isolation, the
  mock isolation. When a whole file fails for no reason it names, start here.

---

## License

Apache License 2.0, see [LICENSE](LICENSE) and [NOTICE](NOTICE). "Quarkino" is a trademark of Quarkino; see NOTICE.
