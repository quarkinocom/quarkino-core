---
id: GET /me/preferences
auth: user
feature: "—"
test: test/endpoint/account/preferences.test.ts
dependsOn:
  - POST /auth/otp/verify
settings: []
i18n: per-locale
notes: "Describes the registry as well as the answers, so `default` and `value` are two fields on purpose."
---

# GET /me/preferences — scenarios

- **Auth:** user
- **Depends on:** `POST /auth/otp/verify`
- **Test:** `test/endpoint/account/preferences.test.ts`

## Where the coverage is

The registry behaviour — an unregistered key refused, a retired key ignored, one account unable to
read another's answers, the labels resolved in the caller's language — is covered criterion by
criterion against M34 T34.6a in the same file, and is not repeated. 🔴 Those blocks are titled by
acceptance criterion, so `_meta/conventions.test.ts`, which reads a file's endpoints out of its
`describe` titles, registered both endpoints as covered by nothing until this bundle appended an
endpoint-shaped block.

## `default` and `value` are two fields because they answer two questions

`default` is what the registry says for somebody who has never been asked; `value` is what this
person actually gets. Collapsing them would make an explicit answer indistinguishable from a
default, and an instance that later changes a default could not tell whose setting it was allowed to
move. The scenarios read both.

## The list is compared to the registry, never to a number

A pinned count would go red for the right reason and say the wrong thing: it names how many
preferences went missing, not **which**. S1 compares the key sets, which is the same assertion said
in a way whose failure is readable — and it is why adding a preference does not require editing this
test at all.

| #   | Given / When                                   | Then                                                                     | Class  |
| --- | ---------------------------------------------- | ------------------------------------------------------------------------ | ------ |
| S1  | any signed-in account                          | 200; the key set equals the registry's, with no key described twice      | list   |
| S2  | a **different** input: one preference answered | that entry's `value` is the answer and `default` is still the registry's | happy  |
| S3  | no credentials, then a garbage bearer token    | 401 both times                                                           | unauth |
| S4  | any read                                       | no credential material, no account id, no address; one top-level key     | pii    |

**Not applicable:** `validation` (no body, no query beyond the shared `?locale`), `forbidden` (any
signed-in account may read its own; no capability sits above it), `notfound` (the route addresses
the caller), `round-trip` (read-only — the PATCH carries it), `conflict`, `ownership` (asserted in
the criterion-shaped block above), `feature-gate`, `ratelimit` (app default). The `list` class
applies without pagination: the collection is the registry, its length is a constant of the build,
and paginating it would make a settings screen ask for page two.
