---
id: POST /admin/saved-views/
auth: admin
feature: n/a
test: test/endpoint/admin/saved-views.test.ts
dependsOn: []
settings: []
i18n: the query cap behaves differently for Persian than for English — see below
notes: "#941 closed — `MAX_QUERY_BYTES` is enforced with `Buffer.byteLength`, so the ceiling no longer depends on the caller's alphabet."
---

# POST /admin/saved-views/ — creating one

- **Auth:** admin (per-resource capability) · **Feature:** none
- **Test:** `test/endpoint/admin/saved-views.test.ts`

## Already covered elsewhere

M21 T21.4 proves the 403 without the resource capability, the 400 for an unknown resource, the 409
on a duplicate `(owner, resource, name)`, and the 400 on an oversized query. The classes are
re-asserted here only where a stronger assertion was available — the row count beside each refusal,
and the duplicate check proved to be per-owner rather than global.

## Two defaults worth asserting

A new view is `PRIVATE` and not default. Both are asserted in S1 rather than assumed: a view that
arrived shared would publish a half-built filter to every admin holding the capability, and one that
arrived default would silently displace somebody's.

The name is trimmed on the way in, which is what makes the duplicate check meaningful — without it
`"Paid"` and `"Paid "` are two views with one name on screen. Measured: removing the trim reddens S1
alone.

## The cap was named in bytes and counted in characters (#941, closed)

```ts
const MAX_QUERY_BYTES = 8192;
if (JSON.stringify(query ?? null).length > MAX_QUERY_BYTES) {   // was
if (Buffer.byteLength(JSON.stringify(query ?? null), "utf8") > MAX_QUERY_BYTES) {   // is
```

`String.prototype.length` is UTF-16 code units. For ASCII the two agree, which is why this read as
correct on inspection. Persian is two UTF-8 bytes per character, so the real ceiling was about twice
the stated one — and the amount a saved view could store was a function of the caller's alphabet,
which is both the wrong axis and, for an instance whose primary content language is Persian, the
wrong direction.

Measured in S2: a query of 5,000 Persian characters serialises to 5,008 UTF-16 units and 10,008
UTF-8 bytes. It was accepted — stored at roughly 10 KB against a cap named 8 KB — and is refused now.

The payload **straddles** the cap deliberately: under it by the old measure, over it by the new one.
A string over by both would be refused by either implementation and would pin nothing. S2b is the
other direction — 3,000 Persian characters are still accepted, because a check that refused every
non-ASCII query would satisfy S2 and make saved views unusable in the language this instance is
written for.

Renaming the constant to `MAX_QUERY_CHARS` would also have made the name and the behaviour agree,
and is the weaker fix: the cap exists for storage, and storage is bytes. `savedViewSchema`'s `query`
is an unconstrained `{}` — there is no serialisation net downstream, so this check is the only bound
on what is stored and echoed back.

## Scenarios

| #   | Class              | Expect                                                                                                             |
| --- | ------------------ | ------------------------------------------------------------------------------------------------------------------ |
| S1  | happy · round-trip | 201 — the row, the trimmed name, PRIVATE and not default                                                           |
| S2  | validation         | 400 — a Persian query past the cap in BYTES, straddling it (#941)                                                  |
| S2b | validation         | 201 — the same alphabet under the cap; the control on the repair                                                   |
| S3  | validation         | 400 — a whitespace-only name, and nothing is written                                                               |
| S4  | validation         | 400 — a resource nobody declares, and nothing is written                                                           |
| S5  | conflict           | 409 — a duplicate for the same owner; a colleague may reuse the name                                               |
| S6  | forbidden          | 403 — without the resource capability, and nothing is written                                                      |
| S7  | unauth             | 401 — no cookie, and nothing is written                                                                            |
| S8  | validation         | 422 on `query.reportKey` — a favourite naming no report, or one the caller cannot run: one body for both (#406 R2) |
