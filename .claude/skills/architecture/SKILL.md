---
name: architecture
description: Architecture rules for this Fastify/Prisma/BullMQ backend and its governing principles. Use whenever designing or changing system structure — adding a service/module, changing the data model, touching the queue/worker, or deciding where logic lives. Read before any non-trivial design.
---

# Architecture Rules

A TypeScript backend on **Fastify + Prisma (Postgres) + BullMQ/Redis**, with an HTTP API server and a background **worker** process.

## Governing principles
1. **Layered separation of concerns.** HTTP concerns, business logic, and data access are distinct layers (see below). Business rules never live in controllers or route handlers.
2. **Borrow the algorithm, own the model.** Use maintained libraries for solved problems (auth hashing, JWT, validation, queueing, mail). Don't rebuild solved problems; add a dependency only when it's maintained, permissively licensed, and adds real value.
3. **Foundation before features.** Correct auth, validation, data integrity, error handling, and tests come before nice-to-haves.
4. **Test-first for core/bugfixes** (see the `testing` skill). Config via environment (12-factor); no hardcoded secrets/hosts.

## Layering (strict)
`Routes → Controllers → Services → Repositories → Prisma`
- **Routes**: registration, schema/validation, auth preHandlers. No business logic.
- **Controllers**: HTTP only (parse/validate input, call a service, shape the response). No business logic, no direct DB.
- **Services**: orchestration + domain/business logic. Keep them focused — a service that grows fat or gains multiple responsibilities should be split into smaller domain modules.
- **Repositories**: data access only (Prisma). Soft-delete/audit aware where applicable.
- Keep external integrations (mail, third-party APIs, auth providers) behind small, mockable adapters — not scattered raw calls inside services.

## Folder structure (per-feature within each layer)
The layer folders are **grouped by feature**, and every layer reuses the **same feature-folder names** — so a feature is one predictable hop in each layer:
`controllers/cart/`, `models/cart/`, `routes/cart/`, `services/cart/`, `repositories/cart/`.

- **Where a new file goes.** Pick the layer first (route/controller/service/repository/model), then the **feature subfolder** named after the domain. The canonical feature-name set is whatever `src/services/*/` already uses (auth, account, cart, case, catalog, checkout, content, coupon, dashboard, features, form, media, menu, newsletter, notifications, order, reference, search, security, seo, settings, shipping, spec, taxonomy, user, admin, admin-bulk/nav/search, …). Reuse an existing name; don't invent a synonym for one that exists.
- **New feature.** Add the matching `src/<layer>/<feature>/` folder in **each** layer it touches — mirror the name across layers. A single-file feature folder is fine (consistency beats a shorter path); don't dump a new feature's files at a layer's root.
- **Naming.** Keep the established suffixes: `*.controller.ts`, `*.routes.ts`, `*.service.ts`, `*.repository.ts`, `*.schemas.ts`/`*.types.ts`/`*.mappers.ts` (models). Self-registering registries stay co-located (`*.events.ts`, `*.widgets.ts`, `*.search.ts`, `*.bulk.ts`, `*.features.ts`) with an explicit import in that registry's `registry.ts`/`index.ts`.
- **Stays flat (NOT feature-grouped).** Cross-cutting infra is shared, not a feature: `src/plugins/`, `src/utils/`, `src/config/`, `src/lib/*` (already sub-organized), `src/database/`. The truly shared `src/models/common.schemas.ts` and the route registrar `src/routes/index.ts` stay at their folder root.
- **Moving files.** Never hand-edit import paths across a move. `git mv`, then run `node scripts/reorg-imports.mjs moves.json` (an IDE-style relative-import rewriter — `moves.json` is `[[oldRel, newRel], …]`); it fixes every relative `.js` import project-wide, including test `vi.mock`/`await import` strings. Then `tsc` (catches any miss) + the suite.
- **Test-infra note.** Vitest globs `src/**/*.test.ts` + `test/**`, so co-located `*.test.ts` files still run after a move; a NEW no-FK table must be added to the `TRUNCATE` list in `test/helpers/db.ts` (CASCADE from `users` won't reach it).

## API server vs worker
- The HTTP server (`src/server.ts`) and the background worker (`src/worker.ts`) are separate processes sharing the domain/service layer.
- **Queue jobs must be idempotent and retriable** — a job may run more than once; design for at-least-once delivery. No critical work only in-memory; enqueue it.
- Long/slow/external work (email, heavy processing) belongs on the queue, not in the request path.

## Data & migrations
- Prisma schema is the source of truth for the data model; every change ships a migration (`prisma migrate`), safe and reversible.
- Reads use indexes; avoid N+1; wrap multi-step writes in transactions.
- **A migration that grants a capability JOINs against `roles`; it never `INSERT ... VALUES` a hardcoded `role_id`.** `ON CONFLICT DO NOTHING` absorbs a duplicate, not a missing parent row, so a blind grant dies on the foreign key against an empty `roles` table (#552). `test/unit/migration-conventions.test.ts` refuses one; see [`docs/authorization.md`](../../../docs/authorization.md) for the form.
- **Every new model needs a retention class** (`src/services/retention/policy.ts`), a privacy classification (`src/services/privacy/personal-data.ts`) and an organisation scope (`src/services/authz/scoped-tables.ts`) — each has a test that fails naming the model. Retention defaults to `retained`; see [`docs/retention.md`](../../../docs/retention.md). A scheduled purge is registered in `src/services/retention/registry.ts`, never written free-standing: one targeting a retained table fails at boot.

## Errors, config, security posture
- One typed error hierarchy (`AppError`) mapped to HTTP status codes at the boundary; never leak internals/secrets in errors or logs.
- All configuration comes from validated env (fail fast on missing/invalid required config at boot).
- Authorization is enforced server-side from the DB; least privilege for tokens and integrations.

## Consistency
Match the existing structure and naming when adding modules. Uniformity is a feature — read neighboring files first.
