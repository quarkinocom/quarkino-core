---
id: POST /me/saved-searches/
auth: user
feature: "—"
test: test/endpoint/account/saved-searches.test.ts
dependsOn:
  - POST /auth/otp/verify
settings: []
i18n: the refusals are keyed messages; the search's own name is stored as the visitor typed it
notes: "Upsert on (userId, TRIMMED name). The ceiling is on how many are kept, so editing at the limit still works."
---

# POST /me/saved-searches/ — scenarios

- **Auth:** user · **Feature:** none
- **Test:** `test/endpoint/account/saved-searches.test.ts`

## What is stored is a question, and its identity is its trimmed name

Saving is an **upsert on `(userId, name)`**, where `name` is the trimmed form. Two consequences
worth testing rather than reading:

- Saving `"  Recent bags  "` and then `"Recent bags"` is **one** search, not two. If the trim
  happened after the uniqueness check, a client that pads its input would fill the visitor's
  twenty-five-search ceiling with copies of one search.
- A name of nothing but spaces **passes the schema** — `minLength: 1` sees three characters — and is
  refused by the service, because the emptiness only exists after the trim. That is why S5 asserts a
  keyed domain refusal rather than `details.fields`: no schema was violated.

## The ceiling is on how many are KEPT

`if (!existing && kept >= MAX)`. The negation is the whole scenario: a visitor sitting at 25 who
cannot repair a search they already have is stuck with it, so an **edit** at the ceiling is allowed
and only a **new** name is refused. Dropping `!existing` reddens exactly one scenario (S11), and it
is the half a test that only pushed past the limit would never reach.

## 🔴 What this endpoint cannot currently store — issue #933

`filters` is validated against the list-filter registry at save. On the `content_list` surface the
registry offers exactly one filter, `fields` (every other one declares `surfaces:
["catalog_list"]`), and `compileFilterTree` checks each predicate's key against an allow-list held
in a module seam that `saveSearch` never sets. The allow-list is therefore always empty, and **every
field predicate is refused** — `400 Unknown filter field: category`, for a field the content type
declares and the public list filters on happily.

So the only saved search that can exist today is one whose filters are `{}`. S15 is the scenario
that says otherwise; it is `skip`ped with the issue linked rather than rewritten to pass, and it
should be the first thing that goes green when #933 is fixed. See the run endpoint's document for
the second defect behind this one, which fails **open**.

| #   | Given / When                                                 | Then                                                                                          | Class                 |
| --- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------- | --------------------- |
| S1  | a valid name, type and empty filters                         | 200; the row exists with the caller as `userId`, the name, the type and the filters as sent   | happy · round-trip    |
| S2  | a second search against a different content type             | 200; both are listed, newest first                                                            | happy                 |
| S3  | the same name saved twice with a different type              | 200 and the **same id**; one row; the type is the second one                                  | round-trip · conflict |
| S4  | `"  Recent bags  "`, then `"Recent bags"`                    | persisted as `Recent bags`; the second save returns the same id; still one row                | round-trip            |
| S5  | a name of three spaces                                       | 400 `BAD_REQUEST` from the service — the schema saw three characters                          | validation            |
| S6  | empty name · 81-character name · no `typeKey` · no `filters` | 400 `REQUEST_VALIDATION`, each naming the offending field in `details.fields`                 | validation            |
| S7  | `filters: "price<100"`, then `filters: []`                   | 400 naming `filters` — a stored query string is a stored parser                               | validation            |
| S8  | an undeclared property (`schedule`)                          | 400 `REQUEST_VALIDATION`; nothing is stored and silently ignored                              | validation            |
| S9  | a `typeKey` no content type answers to                       | 404 `NOT_FOUND` in the standard envelope                                                      | notfound              |
| S10 | `filters: { retiredFilter: "x" }`                            | 400 naming `retiredFilter`, so the visitor can act on it rather than facing an opaque refusal | validation            |
| S11 | 25 kept, then a 26th name; then an edit of an existing one   | 409 `CONFLICT` naming the limit; the edit is 200 and the count stays 25                       | conflict              |
| S12 | two accounts save the same name                              | two distinct rows, each owned by its own account — uniqueness is per account                  | ownership             |
| S13 | no cookie with a malformed body; then a garbage token        | 401 both times, carrying **no** `details.fields`; nothing is written                          | unauth                |
| S14 | a successful save, response read as raw text                 | exactly the six declared fields; the owner's id is absent from the body                       | pii                   |
| S15 | a `fields` predicate on a declared field                     | 200 and the tree is read back — **skipped, blocked by #933**                                  | happy · round-trip    |

**Not applicable.** `forbidden` (a session is the only requirement), `list`, `feature-gate` (not
gated), `locale` (the stored name is the visitor's own text, never translated), `ratelimit` (bounded
by the per-visitor ceiling, which is a better limit than a rate for this shape: it bounds the table
rather than the rate of arrival).

## Audit — what already covered this before the bundle

`test/integration/saved-searches.test.ts` covers the upsert (`saving the same name twice updates`),
the ceiling and its edit exception (`AC 8`), the non-object `filters` (`AC 9`) and the unknown
filter key at save (`AC 4 & 5`). Those are not rewritten here. Every one of them saves
`filters: {}`, which is why nine passing tests never touched #933.
