---
id: GET /admin/i18n/review/
auth: admin
feature: "—"
test: test/endpoint/admin/translation-review.test.ts
dependsOn:
  - POST /admin/auth/login
settings:
  - translation_review_required
i18n: the queue is about translations; its own payload is ids, counts and provider keys
notes: "DERIVED — a DRAFT carrying machine-origin rows IS the queue. There is no status field to drift."
---

# GET /admin/i18n/review/ — scenarios

- **Auth:** admin · **Permission:** `content.*.view`
- **Test:** `test/endpoint/admin/translation-review.test.ts`

## The queue is derived, which is why it has nothing to filter by

A draft carrying machine-origin rows **is** the review state. No status column exists, so there is
nothing to get out of sync with the rows underneath — and nothing for a `status` query parameter to
mean. The querystring is pagination and nothing else, and an unknown key is refused rather than
ignored.

🔴 **`?locale=` is not an unknown key anywhere in this API.** The validator injects an optional
`locale` into every querystring schema that does not declare one — "every request carries an optional
locale", written once rather than in seventy schemas. A scenario reaching for `locale` as its example
of an unknown parameter is wrong about a protocol rule rather than about this endpoint, and it will
pass for the wrong reason. S3 asserts both halves: `status` is refused, `locale` is accepted.

## What a row carries, and why

`machineFields` and `providerKeys` are what make the queue triageable — how much of this entry a
machine wrote, and which machine. Without them a reviewer opens every sheet to find out whether it is
one field or forty.

| #   | Given / When                                                 | Then                                                                                             | Class        |
| --- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ | ------------ |
| S1  | one machine-marked draft                                     | 200; the six declared fields exactly; `machineFields` 1 and `providerKeys` `["fake"]`; page meta | happy · list |
| S2  | nothing awaiting review                                      | 200 `{ entries: [], total: 0, page: 1, pageSize: 20 }`                                           | list         |
| S3  | `?page=0` · `?pageSize=101` · `?status=DRAFT` · `?locale=fa` | 400, 400, 400 — and **200** for `locale`, which is a protocol parameter                          | validation   |
| S4  | three drafts, `?pageSize=2`                                  | 2 then 1; `total` 3 on both pages                                                                | list         |
| S5  | no session, on all four paths of this surface                | 401 each, before the grant is consulted; nothing released                                        | unauth       |
| S6  | a bare admin, on all four paths                              | 403 each                                                                                         | forbidden    |
| S7  | an operator holding only `translation_review:manage`         | 403 — the verb grant is not a read grant                                                         | forbidden    |

Rows S6 and S7 are proved by the blocks this file already carried from M61 T61.7 and are referenced
rather than rewritten.

**Not applicable.** `round-trip` (a read), `conflict`, `notfound` (no identifier in the route),
`feature-gate` (`translation_review_required` gates PUBLISHING, not this read — the setting only ever
tightens), `pii`, `ratelimit`.

## Who is reviewing (F-046)

The queue is narrowed by the caller's visibility as well as by the organisation: a draft restricted
to roles the caller lacks is not listed, and is not in `total`. `instance:manage` sees every draft,
as everywhere else.
