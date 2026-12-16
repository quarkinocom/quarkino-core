---
id: GET /admin/content-fields/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/content-fields.test.ts
dependsOn:
  - POST /admin/content-fields/
settings: []
i18n: error messages only
notes: "Reads a deactivated field too — the read is by id, and `isActive` filters the picker, not the record."
---

# GET /admin/content-fields/{id} — scenarios

- **Auth:** admin · **Permission:** `content_types.view`
- **Depends on:** `POST /admin/content-fields/`
- **Test:** `test/endpoint/admin/content-fields.test.ts`

## The read that has to keep working after the field is retired

`findContentFieldById` filters on nothing but the id, so a deactivated field is still readable here
while being absent from `GET /`. That asymmetry is deliberate and load-bearing: the entry editor has
to render a value stored under a field the picker no longer offers, and a 404 here would make a
retired field's historical content unreadable — which is precisely what deactivation exists to avoid.
So S3 is not a curiosity, it is the reason the two endpoints filter differently.

## What this endpoint is for in a bundle about writes

It is the round-trip surface for the other five. Every write scenario in this bundle reads back
through `expectPersisted` **and**, where the shape matters, through this endpoint — because the two
can disagree: the row is what Prisma stored, this is what Fastify's response schema is willing to
serialise. `contentFieldSchema` declares its properties without `additionalProperties`, so Fastify
strips anything the mapper adds that the schema does not name. A test that only asserts the row would
not notice a field the API has silently stopped returning.

## Lenses

- **ui** — claimed the editor needs `config` back in the same shape it sent. Survives: `config` is
  `{ type: ["object","null"], additionalProperties: true }`, so it is echoed whole. S2 asserts it.
- **operator** — claimed the record should say whether anything uses it. It does not, and that is a
  gap the delete's 409 covers by refusing rather than by informing. Recorded, not filed: no data is
  at risk and the refusal is safe.
- **customer / super-admin / ux** — dismissed. No user object, no tenant column, single call.

| #   | Given / When                                     | Then                                                                        | Class     |
| --- | ------------------------------------------------ | --------------------------------------------------------------------------- | --------- |
| S1  | an existing TEXT field                           | 200; `id`, `key`, `label`, `type`, `isActive` match the row                 | happy     |
| S2  | a GROUP field with two sub-fields                | 200; the normalised `config.subFields` comes back whole — a different shape | happy     |
| S3  | 🔴 a field that has been deactivated             | 200, not 404 — the record outlives its place in the picker                  | happy     |
| S4  | an id that does not exist                        | 404 `NOT_FOUND` in the standard envelope, never a 500                       | notfound  |
| S5  | an id that is not a cuid at all                  | 404, not a 500 — a malformed id is a miss, not a crash                      | notfound  |
| S6  | no cookie; then a garbage token                  | 401 both times                                                              | unauth    |
| S7  | an admin holding `media:manage`; then a customer | 403 both times                                                              | forbidden |
| S8  | any successful read                              | the body carries no `passwordHash`/token material at any depth              | pii       |

**Not applicable:** `round-trip` (read-only), `validation` (the only input is a path id, covered by
S5), `conflict`, `list`, `ownership` (no owner column), `feature-gate` (unflagged), `locale` (authored
labels; the translated read is `GET /admin/field-metadata/content/{key}`), `ratelimit` (admin default).
