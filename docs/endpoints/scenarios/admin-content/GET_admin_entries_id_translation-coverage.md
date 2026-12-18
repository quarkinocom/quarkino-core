---
id: GET /admin/entries/{id}/translation-coverage
auth: admin
feature: "—"
test: test/endpoint/admin/entries.test.ts
dependsOn:
  - GET /admin/entries/{id}
settings: []
i18n: per-locale
notes: "Reports on the whole sisterhood, not on this entry: it answers for every configured locale, including the ones with no sister at all. #866: it resolved the entry with no organisation axis, so another tenant's sisterhood was readable."
---

# GET /admin/entries/{id}/translation-coverage — scenarios

- **Auth:** admin · **Permission:** `content.*.view`
- **Depends on:** `GET /admin/entries/{id}`
- **Test:** `test/endpoint/admin/entries.test.ts`
- **Tenancy (#866):** `test/endpoint/admin/entry-subresource-tenancy.test.ts` — the 🔒 rows below

## It answers about the group, and about locales that have nothing in them

Addressed by one entry's id, but the subject is the `translationGroupId` — the sisterhood that entry
belongs to. On a brand-new English entry with Farsi configured:

```json
{
  "entryId": "…",
  "groupId": "…",
  "sourceLocale": "en",
  "sourceRevision": 8,
  "covered": 0,
  "stale": 0,
  "missing": 1,
  "locales": [
    {
      "locale": "fa",
      "state": "missing",
      "entryId": null,
      "humanAuthored": false,
      "reviewNeeded": false,
      "machineFields": [],
      "staleFields": []
    }
  ]
}
```

The row for `fa` exists with `entryId: null`. That is the endpoint's real job: **a locale with no
sister is reported, not omitted.** An implementation that listed only existing sisters would return an
empty array here and look correct — the same shape as "fully covered" — which is the failure that
makes a coverage report worse than none. S1 asserts the `missing` row exists and names the locale.

`sourceRevision` is what `stale` is computed against: a sister translated from revision 5 of an entry
now at revision 8 is present but out of date, which is a third state distinct from covered and
missing.

## `covered + stale + missing` should equal the configured locale count

The three counters and the `locales` array are two representations of one answer, and they are
computed together. Asserting the arithmetic (S3) is cheap and catches a class of drift a per-field
assertion would not: a locale counted in one representation and dropped from the other.

## Lenses

- **operator** — the lens this endpoint serves: "what is left to translate". Its claim is the
  missing-row prose above.
- **i18n** — claimed the answer must not depend on the caller's own `?locale`; the report is about
  content, not about the reader. Survives → S4.
- **ui** — claimed one screen needs both the counters and the per-locale detail without a second call.
  Served.
- **customer / super-admin** — dismissed. Admin-only, no user object.

| #   | Given / When                                         | Then                                                                          | Class     |
| --- | ---------------------------------------------------- | ----------------------------------------------------------------------------- | --------- |
| S1  | 🔴 an entry with no sisters, Farsi configured        | 200; `missing: 1` and a `locales` row for `fa` with `entryId: null`           | happy     |
| S2  | an entry that has a Farsi sister                     | that locale's row reports it, with a non-null `entryId` — a different case    | happy     |
| S3  | 🔴 either of the above                               | `covered + stale + missing` equals the number of rows in `locales`            | happy     |
| S4  | 🔴 the same entry read at `?locale=fa`               | the same report — it describes the content, not the reader                    | locale    |
| S5  | an id that does not exist; then a soft-deleted entry | 404 `NOT_FOUND` both times, never a 500                                       | notfound  |
| S6  | no cookie; then a garbage token                      | 401 both times                                                                | unauth    |
| S7  | an admin holding `media:manage`; then a customer     | 403 both times                                                                | forbidden |
| S8  | any successful read                                  | no credential material at any depth                                           | pii       |
| S9  | 🔒 an entry id belonging to another organisation     | 404 — it answered with that tenant's whole sisterhood and stale fields (#866) | ownership |

**Not applicable:** `round-trip` (read-only), `validation` (path id only, covered by S5), `conflict`,
`list` (a fixed set of configured locales, not a paged collection), `ownership` (covered by S9 and
`entry-subresource-tenancy.test.ts`), `feature-gate` (unflagged), `ratelimit` (admin default only).

## A sister out of sight (F-046)

A sister the caller may not open is left out, and so is its locale: it is neither covered nor
missing for them, so the counts cover only the locales they may act on.
