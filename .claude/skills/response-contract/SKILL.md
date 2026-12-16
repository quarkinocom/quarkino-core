---
name: response-contract
description: The standard HTTP response/error contract for this backend — the error envelope, the stable error-code registry, and the localization message-catalog seam. Use whenever adding or changing an endpoint, throwing an error, or shaping a response, so every route speaks the same shape and nothing user-facing is hardcoded.
---

# Response Contract

The one shape every endpoint returns, and the rules that keep it stable, localizable, and transport-agnostic. Built in M25 (T25.1); localization filled in by M27.

## The error envelope

Every failing request returns exactly:

```json
{ "error": { "code": "STRING", "message": "human text", "details": { } } }
```

- `code` — a **stable, machine-readable** string from the registry. Clients switch on it. **Never rename a code silently.**
- `message` — human text, **resolved through the i18n catalog seam** (English today, localized by M27). It is a fallback, not the source of truth.
- `details` — optional structured extras. **Per-field validation errors go under `details.fields`** as a `{ fieldName: message }` map (aligned to the Google API error model). Not present when there's nothing structured to add.

This mirror-image lives in `src/models/common.schemas.ts` (`ErrorResponse` / `errorRef`) and is emitted centrally in `src/plugins/errorHandler.plugin.ts`. Route handlers and services just `throw` — only the handler decides status + shape.

## Rules

1. **Throw typed errors** from `src/utils/app-error.ts` (`AppError` subclasses). Each carries a `statusCode`, a `code` from the registry, a default `message`, and optional `details`. Never `reply.code(4xx).send({ error… })` by hand in a service.
2. **Every code lives in `src/i18n/error-codes.ts`** (`ERROR_CODES`). Adding an error class → add its code there first. A unit test asserts every subclass's code is registered.
3. **Never hardcode a user-facing string as the final word.** The default English `message` is the *fallback*; the real text comes from the catalog seam so M27 can localize it. New granular messages get a granular code + a catalog entry (see the `i18n` skill), not a bare string.
4. **Validation → `details.fields`.** Domain field errors → `ValidationError(fields)` (422, `VALIDATION_FAILED`). Request-schema/AJV failures are mapped by the handler → `REQUEST_VALIDATION` (400) + `details.fields`.
5. **Dedicated 422 response schemas must model `details.fields`.** `fast-json-stringify` strips any property not in the response schema — so a route that serialises a validation error against its own schema (e.g. `submitValidationErrorSchema`, `settingValidationErrorSchema`, content `validationErrorSchema`) MUST include `error.details.fields`, or the field map silently vanishes. When you add a field to an error body, update the schema too.
6. **500s never leak internals** — generic message, original logged via `request.log.error`. No stack traces, SQL, or identifiers in the body.

## Transport-agnostic

The durable asset is the **code registry + message catalog**, not the wire shape. A future GraphQL layer reuses the same `code` under `extensions.code` and reserialises the same internal model — so keep error meaning in the code/catalog, not in transport-specific text.

## Success responses

- Return typed DTOs with an explicit `response` schema per status (drives both validation and the OpenAPI docs).
- List endpoints: `{ items|entries|…, total, … }` with pagination echoed back.
- Set `ETag`/`Cache-Control` on cacheable reads; `Content-Language` once M27 lands.

## Localized messages (M27)

- The envelope stays `{ error: { code, message, details? } }`. `code` is the stable machine string; `message` is now **localized** for the request locale via the message-key catalog.
- A `throw` carries a **`messageKey`** (`domain.reason`) + optional `params` — never a hardcoded user-facing sentence. See the `i18n` skill for the key convention. The handler resolves `messageKey ?? code` for the negotiated locale, falling back to the throw's English string.
- Field errors under `details.fields` are localized too (AJV keyword keys + domain keys). Field **paths** stay machine identifiers; human field **labels** are a frontend concern.
