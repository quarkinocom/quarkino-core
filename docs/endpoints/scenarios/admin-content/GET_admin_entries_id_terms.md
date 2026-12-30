---
id: GET /admin/entries/{id}/terms
auth: admin
feature: "—"
permission: content.*.view
test: test/endpoint/admin/entry-prices-specs-terms-translations.test.ts
dependsOn:
  - PUT /admin/entries/{id}/terms
settings: []
i18n: each term's displayName, in the request's language
notes: "What the PUT replaces, read back (#368). The terms of a vocabulary whose field the reader may not see are left out, and hasWithheld says so."
---

# GET /admin/entries/{id}/terms — scenarios

- **Auth:** admin · **Permission:** `content.*.view`, as the entry itself
- **Test:** `test/endpoint/admin/entry-prices-specs-terms-translations.test.ts`; another organisation's entry in
  `test/endpoint/admin/entry-subresource-tenancy.test.ts`

## Why it is a read of its own

An entry's answer carries the terms its TAXONOMY fields name, inside `data`. Those set through `PUT` belong to no
field and were in no answer, so a screen that opened the entry could not show what its save would replace.

It answers every term of the entry, whichever way it was set, with the vocabulary it is in, as `GET /admin/terms/`
names a term. A retired term is there, with `isActive: false`: it is still assigned.

## What can go wrong that a status code does not describe

A TAXONOMY field may ask for a permission to be read. The entry's own answer withholds it, so its vocabulary's terms are
withheld here too. The `PUT` replaces the whole set: a client that sent this list back would remove what it was never
shown. `hasWithheld: true` is what tells it so.

## Scenarios

| #   | Given / When                                                                      | Then                                                                                  | Class                             |
| --- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------- |
| S1  | an entry with no term                                                             | 200; both lists empty, `hasWithheld: false`                                           | `happy`                           |
| S2  | two terms set by the `PUT`, one translated; a Persian reader                      | 200; both, by name, `displayName` in Persian where there is one                       | `happy` · `round-trip` · `locale` |
| S3  | 🔒 a term of a field that asks for a permission; a reader without it              | that term absent, its vocabulary not named, `hasWithheld: true`; whole for who has it | `pii`                             |
| S4  | an id nobody has; 🔒 pinned to a role the reader lacks; 🔒 another organisation's | 404, the same                                                                         | `notfound` · `ownership`          |
| S5  | no cookie                                                                         | 401                                                                                   | `unauth`                          |
| S6  | an admin without `content.*.view`                                                 | 403                                                                                   | `forbidden`                       |

**Not applicable.** `validation`: no input but the id. `conflict`: a read. `list`: one entry's terms, not paged.
`feature-gate`, `ratelimit`: none of its own.
