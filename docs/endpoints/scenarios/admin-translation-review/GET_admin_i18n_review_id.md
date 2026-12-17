---
id: GET /admin/i18n/review/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/translation-review.test.ts
dependsOn:
  - GET /admin/i18n/review/
settings: []
i18n: the sheet's whole subject is the pair of locales — the source's and the entry's
notes: "Stores nothing. The reviewer's edit goes through the ordinary validated entry update."
---

# GET /admin/i18n/review/{id} — scenarios

- **Auth:** admin · **Permission:** `content.*.view`
- **Test:** `test/endpoint/admin/translation-review.test.ts`

## 🔴 A read that writes nothing, asserted by counting

The sheet is a projection of rows that already exist. It writes no "seen" marker, no audit entry and no
memory unit — and that is load-bearing rather than incidental: a review surface that recorded being
opened would be a second state to keep true, which is exactly what deriving the queue from the origin
rows avoids.

You cannot break an absence, so S2 is proved by **building** the thing the claim forbids: adding a
`recordAudit` to the read turns it red. The assertion itself is three counts before and after.

## `machineText` is read through the content type's declared fields

Not out of the `data` column directly. A type with no declared translatable fields yields
`machineText: null` however full the column is — which is how a fixture can satisfy every count in this
file and prove nothing about the text. The fixture declares the field for that reason, and says so.

`sourceChanged` is a **flag, not a refusal**: a source that moved after the machine read it is
something a reviewer must see, and deciding for them would be the wrong call.

| #   | Given / When                                          | Then                                                                                     | Class     |
| --- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------- | --------- |
| S1  | a draft with one machine field                        | 200; the five declared keys; each field's six; the machine's text; `sourceChanged` false | happy     |
| S2  | the same read, with rows counted before and after     | no origin row, no audit row, no memory unit is written                                   | happy     |
| S3  | an id that is not an entry                            | 404 in the standard envelope                                                             | notfound  |
| S4  | another organisation's draft, and a made-up id        | 404 with the same code — the tenancy answer and the absence answer are one answer        | ownership |
| S5  | a bare admin; an operator holding only the verb grant | 403 each                                                                                 | forbidden |

Rows S4 and S5 are proved by the blocks this file already carried from M61 T61.7 and are referenced
rather than rewritten.

**Not applicable.** `validation` (one path parameter, unbounded by design — any string that is not an
entry is S3's 404), `round-trip` (a read, and S2 is the assertion that it stays one), `conflict`,
`list`, `feature-gate`, `ratelimit`.

## Who is reviewing (F-046)

An entry restricted to roles the caller lacks is **404** `entry.not_found`, the same answer as an id
in another organisation. Approving or rejecting it is refused the same way.
