# API contract audit — findings (#532)

> **Question that started it** (owner, 2026-08-22): _"نگرانم که از این دست موارد دیگه چی ممکنه در
> بیاد"_ — what else is like #530 and #531?

## Method

Driven from the **live OpenAPI document** (`app.swagger()`), not a hand-written list, so coverage is
total by construction and an endpoint added tomorrow is swept without anyone remembering to add it.
404 endpoints, every applicable check, every time the suite runs.

Every finding below was reproduced before being called a defect. A finding from reading code alone
is a hypothesis.

## The class being hunted

#530 and #531 shared a shape: **the declaration was correct, the enforcement was absent, and nothing
failed.** Fastify resolves a disagreement between the schema and the handler _silently_ — dropping
undeclared fields on the way in (`removeAdditional`, #530) and on the way out (the response
serialiser). A field can be returned by a handler forever without one reaching a client.

## Findings

### 1. Three hand-written copies of the error envelope — CONFIRMED, fixed

`validationErrorSchema` (content entries), `settingValidationErrorSchema` (settings) and
`submitValidationErrorSchema` (form submissions) were byte-identical re-declarations of
`ErrorResponse`, used on 13 routes.

Each omitted `additionalProperties: true` on `details`. The shared envelope has it; the copies did
not. Reproduced against `fast-json-stringify`, the serialiser Fastify actually uses:

```
handler produced : {"fields":{"code":"already taken"},"conflictingId":"clx123","retryAfter":30}
local 422 schema : {"fields":{"code":"already taken"}}
ErrorResponse    : {"fields":{"code":"already taken"},"conflictingId":"clx123","retryAfter":30}
```

**Not a live defect today** — every `AppError` currently puts only `fields` in `details`. It was a
trap armed for whoever added the first non-`fields` detail, and `AppError`'s constructor accepts
`details: Record<string, unknown>`, so that day was coming. All three deleted; the 13 routes now use
`errorRef`.

### 2. `produces: ["text/csv"]` mislabelled the error responses — CONFIRMED, fixed

`GET /admin/users/export` and `GET /admin/forms/{id}/submissions/export` declared a blanket
operation-level `produces`. fastify-swagger applies that to **every** response, so the document
claimed a `401` body was a CSV:

```
before → 401 content types: [ 'text/csv' ]
after  → 401 content types: [ 'application/json' ]   200: [ 'text/csv' ]
```

A generated client would have tried to parse the error envelope as a CSV. Fixed by declaring
per-response `content` instead of a blanket `produces`.

### 3. Three webhooks declared no response at all — CONFIRMED, fixed

`POST /webhooks/stripe`, `/webhooks/carrier/{providerKey}`, `/webhooks/payment/{providerKey}`
returned `{received}` / `{accepted}` / `{error}` with nothing declared, so the document said nothing
and Fastify serialised whatever the handler happened to return. Now declared in
`src/models/webhooks/webhook.schemas.ts`.

They deliberately do **not** use the shared envelope: the reader is the provider, not this API's
clients. Stripe parses `{received:false}` to decide whether to re-deliver, and provider integrations
log the raw body — nesting the reason inside an envelope buries what an engineer needs when a
delivery fails. Recorded as `by-design` in the allowlist.

### 4. Unbounded request inputs — CONFIRMED as a class, ratcheted

**329 fields across 116 endpoints**: strings with no `maxLength`, arrays with no `maxItems`, numbers
with no `maximum`.

None is a live defect. They are the difference between a bound the schema _states_ and one that
happens to exist further down — a column width, the body-size limit. But an unbounded input reaches
the database as it arrives, and the schema is the only place a caller can learn the limit.

Too many for an allowlist and too many for a reviewable big-bang fix, so this is enforced as a
**ratchet**: `docs/endpoints/input-bounds-baseline.json` records the count per endpoint, the sweep
fails when any rises, and it also fails when the baseline is _stale_ after the debt is paid down —
so the number cannot silently drift away from the truth in either direction. Verified against a
deliberate regression.

Regenerate with `npm run audit:bounds` after adding bounds, and commit the smaller number.

### 5. Deliberate exceptions — classified, not silenced

| Endpoint                                                                                             | Rule            | Why it does not apply                                                                                                                                  |
| ---------------------------------------------------------------------------------------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /health/ready`                                                                                  | error envelope  | The 503 carries the SAME status payload as the 200; an orchestrator reads `db`/`redis` to decide routing, and an envelope tells it nothing actionable. |
| `POST /content/{typeKey}/{slug}/comments` · `.../reviews`                                            | error envelope  | The 428 body **is** the proof-of-work challenge to solve and resubmit, not a description of a failure.                                                 |
| `GET /auth/verify-email/{token}` · `/newsletter/confirm/{token}` · `/newsletter/unsubscribe/{token}` | response schema | Opened by a browser from an emailed link and answered with a 302. There is no body — the outcome travels in the redirect target's query string.        |
| the three webhooks                                                                                   | error envelope  | Provider contract, not ours. See finding 3.                                                                                                            |

## Checks that found nothing — recorded as evidence

A check with no findings is a result, not wasted effort (AC8).

| Check                                                                             | Result                                             |
| --------------------------------------------------------------------------------- | -------------------------------------------------- |
| Response schema present but declaring **no properties** (would serialise to `{}`) | **0** — every response schema declares its shape   |
| Success codes other than 204 with no declared content                             | **0 after the fixes above**                        |
| `4xx`/`5xx` declared without the envelope                                         | **0 after the fixes above**, 6 exempt with reasons |

## The rules — the actual deliverable

Added to the existing M30 conformance sweep (`test/endpoint/_conformance/`), not a parallel system:

| Rule                   | Fails when                                                                   |
| ---------------------- | ---------------------------------------------------------------------------- |
| `spec-error-envelope`  | a declared 4xx/5xx does not use `ErrorResponse`                              |
| `spec-response-schema` | a success code other than 204 declares no content                            |
| `spec-input-bounds`    | the unbounded-input count rises for any endpoint, or the baseline goes stale |

Exceptions go in `docs/endpoints/conformance-allowlist.json`, which already enforces that every
entry carries a reason and that anything marked `debt` names a tracking issue. Entries whose
endpoint disappears are reported as stale, so the list cannot rot into a hole.

## Re-running

`npm test` runs all of it. The sweep is part of the normal suite rather than a separate command
precisely because a separate command is one nobody runs.

## Decisions that bend a rule

| Decision                                                                        | Rule                   | Why                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [D-001 — sparse fieldsets: named views](../decisions/D-001-sparse-fieldsets.md) | `spec-response-schema` | A list gains a `?view=` enum, so one operation has more than one success shape. A discriminated `oneOf` still declares its content, but the rule was written when "the response" was one thing and should be re-read when the implementation lands. Not built yet. |

## What this does not cover

Recorded so the gap is known rather than assumed closed:

- **Behavioural checks** — silent caps other than pagination, 200-on-no-op writes, `403` where `404`
  is correct, retry idempotency. These need per-endpoint judgement and belong to the M30 bundles
  (#120), which examine one endpoint at a time.
- **Response-vs-handler drift** — proving a handler returns a field its schema omits needs the
  handler's real output, which means executing every endpoint with realistic data. That is exactly
  what #120 does; this sweep covers what is decidable from the document.
- **Rate-limit and cache-header consistency** — comparable endpoints should agree, but "comparable"
  is a judgement the document does not encode.
