---
id: POST /admin/menus/
auth: admin
feature: menus
test: test/endpoint/admin/menus-and-items.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "Behind the `menus` feature flag, which 404s ahead of auth — a disabled feature is invisible even to a guest. Slug is the public key and is unique."
---

# POST /admin/menus/ — scenarios

- **Auth:** admin · **Permission:** `menus.create` · **Feature:** `menus`
- **Test:** `test/endpoint/admin/menus-and-items.test.ts`

## The feature gate runs before authentication, and that ordering is the property

`featureGated("menus", …)` adds its `onRequest` hook to the **wrapping** scope, so it lands ahead of
the route group's own guards. A disabled feature therefore answers `404` to a guest, to a customer and
to a super-admin alike — the feature behaves as if it were never installed rather than as something
present but forbidden.

That is worth its own scenario rather than a line in the summary, because the natural implementation
gets it backwards: check the credential, then the flag, and a guest learns from the 401 that the
endpoint exists. `#78` moved auth into the same phase and the ordering survived it, which is exactly
the kind of thing that stops being true without anybody noticing.

## The slug is the public key

`GET /menus/{slug}` is how a front end asks for a menu, so the slug is not a label — it is the
contract. It is unique (409 on a duplicate) and pattern-checked (400 on a malformed one), and
`test/integration/admin-menus.test.ts` already owns both of those as _"creates a menu (201), rejects a
duplicate slug (409) and a malformed slug (400)"_. This document asserts the round trip and the
guards that file does not cover.

## Not applicable

- **ownership**, **ratelimit**, **list**, **locale** — no per-actor scoping, no limiter, not a
  collection, and a menu's `locale` column is a filter rather than a translation.
- **pii** — no user in the payload; asserted anyway, since it costs one line.

## Scenarios

| #   | Given / When                                                     | Then                                                                               | Class                  |
| --- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ---------------------- |
| S1  | `{slug, name}`                                                   | 201; the row persists with `isActive: true` and the default layout                 | `happy` · `round-trip` |
| S2  | `{slug, name, layout, location, isActive: false}`                | 201; every field persists and the public read does not serve it                    | `happy` · `round-trip` |
| S3  | A slug already taken                                             | 409 `CONFLICT`; the first menu is unchanged and no second row exists               | `conflict`             |
| S4  | A malformed slug; then no `name`; then an undeclared property    | 400 `REQUEST_VALIDATION` each with `details.fields`; nothing written               | `validation`           |
| S5  | 🔴 The `menus` feature disabled, as a guest and as a super-admin | 404 **both** — the gate runs ahead of auth, so nothing reveals the endpoint exists | `feature-gate`         |
| S6  | No cookie, then a garbage token                                  | 401 both; nothing written                                                          | `unauth`               |
| S7  | An admin holding `content:manage` only                           | 403; nothing written                                                               | `forbidden`            |
| S8  | The 201 body                                                     | carries no `passwordHash`, token or e-mail                                         | `pii`                  |
