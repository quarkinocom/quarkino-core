---
name: tooling
description: The approved tool/library stack for this backend and how to choose new dependencies. Use whenever picking a dependency or a build/test/auth/queue/mail technology. Enforces "borrow the algorithm, don't rebuild a solved problem".
---

# Tooling Standards

Principle: **borrow the algorithm (a maintained in-process library) over rebuilding a solved problem** (auth, hashing, validation, queueing, mail). Every new dependency must be maintained, permissively licensed, and add real value — otherwise don't add it.

## Approved stack (already in use — prefer these)
| Concern | Use |
|---|---|
| HTTP framework | **Fastify** (+ `@fastify/*` plugins: cors, helmet, jwt, cookie, rate-limit, swagger, env) |
| ORM / DB | **Prisma** + `@prisma/adapter-pg` over **Postgres** (`pg`) |
| Migrations | **Prisma Migrate** (`prisma migrate`) — every schema change ships a migration |
| Queue / jobs | **BullMQ** on **ioredis** (Redis); background work runs in the worker process |
| Auth (passwords) | **argon2** (never fast/unsalted hashes) |
| Auth (tokens) | **@fastify/jwt**; OAuth via `google-auth-library` where needed |
| Validation | Fastify JSON-schema at the route boundary (reject unknown fields) |
| Mail | **nodemailer** + **@react-email** for templates |
| Logging | **pino** (+ pino-pretty in dev); structured, secret-redacting |
| Test runner | **Vitest** (+ `@vitest/coverage-v8`) |
| Lint / format | **ESLint** (typescript-eslint) with zero warnings + **Prettier** |
| Dev runner / build | **tsx** (dev) → **tsc** build to `dist/` |
| API docs | **@fastify/swagger** (+ swagger-ui) |

## Choosing a new dependency
1. Is it already solvable with the stack above? If yes, use that.
2. Is the library actively maintained, widely used, and permissively licensed (MIT/Apache-2.0 preferred)?
3. Does it add real value vs. its maintenance/supply-chain cost?
4. Run `npm audit` after adding; keep it clean (fix or justify).

## Hygiene
- Prefer MIT/Apache-2.0. Note copyleft (GPL/AGPL) — may inform design, but don't vendor its code.
- Pin/commit the lockfile; avoid `latest`/floating versions for anything that affects reproducibility.
- Don't introduce a heavy external service where an in-process library suffices.
