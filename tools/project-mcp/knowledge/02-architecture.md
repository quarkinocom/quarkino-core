# Architecture & conventions

## Layered structure (STRICT)

```
routes → controllers → services → repositories → Prisma (src/database/prisma.ts)
```

- **Only repositories touch Prisma.** Controllers are thin (request/response glue). Services hold business logic. Models = JSON schemas (`*.schemas.ts`) + DTO types (`*.types.ts`).
- External integrations in `src/lib/*` behind facades (`lib/shopify/*` [being removed], `lib/email/*`, `lib/queue/*`, `lib/google/*`, `lib/logger.ts`).
- Cross-cutting = Fastify plugins in `src/plugins/*`, registered in `app.ts` in order (env FIRST, then security, cors, rateLimit, auth, swagger, errorHandler, then routes).

## Golden rules (original; some become moot post-Shopify)

- API server calls Storefront API synchronously; **Admin API only from the worker**; webhook handlers only WRITE local DB. (These were Shopify rules — see roadmap for what replaces them.)
- **Never collect card/CVC data** — this stays true; payments move to **Stripe** (hosted/PaymentIntents), not our servers.

## Auth

- Customers: **passwordless** (email OTP + Google). Admins: **password** (argon2id, `src/utils/password.ts`).
- JWT in **HttpOnly cookies** (`access_token` Path=/, `refresh_token` Path=/auth); refresh rotation + theft detection (`token.service.ts`). `authenticate` / `authenticateAdmin` / `authenticateOptional` decorators in `plugins/auth.plugin.ts`. `authenticateAdmin` re-checks role from DB each request.
- Env `COOKIE_SAMESITE` (lax|strict|none; none forces Secure) + `COOKIE_DOMAIN`. Stage runs `none` + `CORS_ORIGIN=*` (reflect any origin) for cross-domain AI-Studio testing; production must revert (see production-checklist).

## Data model (Prisma) — current tables

User (role CUSTOMER|ADMIN, passwordHash?, metadata Json), Address, OtpToken, ExternalIdentity, RefreshToken, ShopifySync [remove], OrderCache [replace], NewsletterSubscriber, WebhookLog [Shopify—replace], FormFieldDefinition, Form, FormField, FormSubmission, FormSubmissionReply.

## The form-builder is the seed of the CMS content-type engine

M9 built a **data-driven form engine**: reusable typed field definitions (TEXT/EMAIL/PHONE/NUMBER/SELECT/MULTISELECT/CHECKBOX/RADIO/DATE, options as JSON), forms = a slug + a selected set of fields (join with per-form order/required/label), submissions = immutable `{key,label,type,value}` snapshots, admin CRUD + a runtime `validateSubmission` engine. **This pattern generalizes directly into content-types + typed fields + content entries for the CMS** (add RICHTEXT/MEDIA/RELATION/REPEATER field types). Reuse it.

## Testing patterns

- vitest, `fileParallelism:false`, `pool:forks`, hermetic `test.env` in `vitest.config.ts` (all secrets set). Test DB auto-migrated by `test/setup/global-setup.ts`, and rebuilt when its history is not a prefix of `prisma/migrations` by name and checksum (after a squash, or an edited migration; only `quarkino_core_test` / `qc_wt<N>_test` and their `_tpl`/`_w<N>` are ever dropped); `test/helpers/db.ts` `resetDatabase()` truncates (keep its table list updated when adding tables).
- Mock queues: `vi.mock("../../src/lib/queue/queues.js")`. Mock Google verify: `vi.mock(".../verify-id-token.js")`. Vary `remoteAddress` per inject to avoid per-IP rate-limit coupling. Capture emailed OTP code from the mocked `transactionalEmailQueue.add` call.

## Email

React Email (.tsx templates) + nodemailer SMTP, CID-embedded logo. Registry in `lib/email/render.tsx` (`EmailTemplateDataMap`). Sent from the worker via `transactionalEmailQueue`. Templates: otp-code, welcome, newsletter-confirm, form-submission-ack, form-admin-reply.

## Security

Helmet CSP (all envs), CORS allowlist (or `*`→reflect), Redis-backed rate-limit (in-memory in tests), pino log redaction (`config/log-redact.ts`), env secrets minLength 32 (fail-fast at boot), TRUST_PROXY for real client IP behind Nginx, empty-JSON-body tolerance hook in `app.ts`.
