---
id: POST /me/cases/
auth: user
feature: "—"
test: test/endpoint/cases/cases.test.ts
dependsOn:
  - POST /auth/otp/verify
settings:
  - "case type config: statuses, initialStatus, formSlug"
i18n: n/a
notes: "The initial status comes from the CONTENT TYPE's config — the transitions are data, not code."
---

# POST /me/cases/ — scenarios

- **Auth:** user
- **Depends on:** `POST /auth/otp/verify`
- **Test:** `test/endpoint/cases/cases.test.ts`

## The statuses are data, and the tests have to prove that rather than assume it

A case type's config carries `statuses`, `initialStatus`, `transitions` and `formSlug`. The
fixtures here declare their own — `draft → submitted → approved` — and the assertions read the
status back **as configured** rather than against a constant. A test written against a hard-coded
`"draft"` would keep passing on the day somebody replaced the config lookup with an enum, which is
the exact regression the design exists to prevent.

## Four ways a create is refused, and they are four different answers

- an unknown **type**, or a type that is not case-enabled → 404 and 400 respectively;
- an unknown **entry slug**, or one that is not published → 404;
- an intake form whose required answers are missing → 422;
- a malformed body → 400.

The unpublished-entry case is worth its own scenario: a draft programme has not been offered to
anybody, and a case opened against one would have a subject nobody has agreed to publish.

## Opening writes a timeline entry, not just a row

`created` with the initial status and the caller as actor. It is the first row of the thing the
detail endpoint and the public tracker both read, and a create that skipped it would leave a case
whose history starts at its submission.

## 🔒 A members-only entry, or another storefront's, is a 404 here (F-054)

Opening a case against an entry reads the entry through the same gate the entry's own page uses
(`findReadableEntry` in `content-read.service.ts`): a published entry whose `data.requires_entitlement` the reader does not hold,
and an entry that belongs to another organisation's storefront, answer **404** in the standard
envelope, byte-identical to an unknown slug. It used to answer 200 for both, so the page was closed
and its satellite stayed open. Nothing is created on a refusal. A member whose entitlements open the page reads this surface
too. Same gate as the case form that precedes it.

| #   | Given / When                                                                          | Then                                                                     | Class        |
| --- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------ |
| S1  | a published entry of a case type, intake answered                                     | 201; the row is the caller's, `draft` **from the config**, not submitted | round-trip   |
| S2  | the same                                                                              | a `created` event naming the caller and the initial status               | round-trip   |
| S3  | the intake's required answer missing                                                  | 422; no case created                                                     | validation   |
| S4  | a **different** input: unknown type, then unknown slug                                | 404 both                                                                 | notfound     |
| S5  | 🔴 an entry that is not published                                                     | 404 — a draft programme cannot be applied to                             | notfound     |
| S6  | a content type that is not case-enabled                                               | 400                                                                      | validation   |
| S7  | `type` missing, `slug` missing, an unknown property                                   | 400 naming the field                                                     | validation   |
| S8  | no credentials, whatever the body                                                     | 401 and **no** `details.fields`                                          | unauth       |
| S9  | 🔒 a members-only entry as a non-member; a public entry on another storefront (F-054) | 404, and no case row                                                     | feature-gate |

**Not applicable:** `forbidden` (any signed-in member may open a case; no capability sits above it),
`conflict` (nothing here is unique — opening two cases for one programme is legitimate),
`ownership` (nothing is addressed by id; the id-bearing verbs carry that class), `feature-gate`
(the case-enabled check is S6 and is a type-config gate rather than a feature flag), `locale` (the
`locale` field selects which translation of the ENTRY is matched, asserted in the integration
suite), `list`, `pii`, `ratelimit` (app default).
