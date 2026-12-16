---
id: GET /admin/media/orphans
auth: admin
feature: "—"
test: test/endpoint/admin/media-orphans.test.ts
dependsOn:
  - POST /admin/media/
settings:
  - orphan_asset_grace_days
i18n: n/a
notes: "Already covered end to end by test/endpoint/admin/media-orphans.test.ts (M56 T56.4, #212). This document records the contract and points at the owner rather than writing a second test of it."
---

# GET /admin/media/orphans — scenarios

- **Auth:** admin · **Permission:** `media.list`
- **Depends on:** `POST /admin/media/`
- **Test:** `test/endpoint/admin/media-orphans.test.ts`

## This endpoint already has its test, and a second one would be a liability

Sixteen cases in `test/endpoint/admin/media-orphans.test.ts` cover this endpoint, one per inbound
relation plus the grace window, the definition, the leak check and the read-only surface. Bundle
acceptance criteria 5 through 10 are each already a named test there.

So this document does what the audit rule asks: it records the contract and names the file that
enforces it. Writing a second test of "an asset referenced by a menu icon is not an orphan" would give
the repository two tests of one rule, which disagree the day the rule changes — and the rule here is
one somebody _will_ change, because the reference set grows every time a model gains an asset column.

The scenario table below is therefore a map of that file, not a plan for a new one. Each row names the
test that holds it.

## What the report says it is, in its own words

The response's first field is a `definition` string, which is unusual and deliberate:

> Asset rows that no record references — six foreign keys and the asset ids embedded in content JSON —
> created more than the grace period ago. This does NOT count storage objects that have no asset row:
> generated export and import files are stored deliberately without one.

A report about deletable files that did not say which of the two populations it means would be acted on
wrongly exactly once. The exclusion is not an oversight — the export and import engines write objects
with no row on purpose.

🔴 It is also, from this bundle, the reason **#923** mattered more than it looked: a failed image
upload left its original in storage with no `Asset` row, so the residue landed precisely in the
population this report is defined not to see. Nothing in the system would ever have found those bytes.

#923 is closed, and the repair is upstream of this report rather than in it: a call that does not
finish now removes what it wrote, and every `put` in the tree carries a row in
`test/endpoint/_meta/storage-write-cleanup.test.ts` saying what happens to its bytes when the call
throws — `cleans-up`, `row-first`, or `content-addressed-retry`, which is bounded rather than zero
and says so. This report's exclusion stays exactly as it was: it is right about the population it
means, and the fix for objects with no row was never to widen it.

## The reference set is derived, not listed

Acceptance criterion 6 asks for two guards that catch different things, and the file has both: the set
of inbound relations is read out of `schema.prisma` and fails **naming a seventh** if a model gains an
asset column, and a separate case asserts every declared relation actually reaches the `where` — a
relation present in the list and absent from the query would be caught by neither the schema guard nor
any single behavioural case.

That pairing is the shape a fail-closed registry needs, and it is why this endpoint is worth reading
before writing a registry anywhere else.

## The grace period, and why an upload in progress is not dead weight

`orphan_asset_grace_days` keeps an asset out of the report until it is old enough. An upload whose form
is still open has no reference yet and is not waste; reporting it would train an operator to delete
work in progress. The window moves with the setting, which is asserted rather than assumed.

## Not applicable

- **round-trip**, **conflict**, **validation** — a read; its only inputs are paging.
- **ownership**, **feature-gate**, **ratelimit**, **locale** — no per-actor scoping, no flag, no
  limiter, nothing translatable.

## Scenarios

| #   | Given / When                                                                          | Then                                                                                                         | Class                  | Held by                                                                |
| --- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------- | ---------------------------------------------------------------------- |
| S1  | An asset nothing references, past the grace period                                    | reported, with its kind and size counted into the totals                                                     | `happy`                | _reports an asset nothing references at all_                           |
| S2  | 🔴 An asset whose only inbound link is its own upload grant                           | reported — a grant is not a use                                                                              | `happy`                | _DOES report an asset whose only inbound link is its own upload grant_ |
| S3  | An asset referenced by an `Attachment`, a menu icon, a term image or a profile avatar | absent, one case per kind (AC5)                                                                              | `happy`                | four named cases                                                       |
| S4  | 🔴 An asset referenced only from a content entry's JSON                               | absent — not a foreign key, and the same rule the delete guard reads (AC5)                                   | `happy`                | _does NOT report an asset referenced only from a content entry's JSON_ |
| S5  | 🔴 A model that gains an asset relation                                               | the derived set fails **naming the seventh**, and every declared relation is proved to reach the query (AC6) | `happy`                | the schema guard pair                                                  |
| S6  | An asset created inside the grace period, and the setting changed                     | absent, then present as the window moves (AC7)                                                               | `happy`                | two named cases                                                        |
| S7  | The report's own `definition` field                                                   | says asset rows, not storage objects (AC8)                                                                   | `happy`                | _says WHICH orphan it means_                                           |
| S8  | 🔒 The serialised body                                                                | no storage key and no URL — a report that counts private files must not become a way to fetch them (AC9)     | `pii`                  | _carries no storage key and no URL_                                    |
| S9  | `POST`, `PATCH`, `DELETE` on the path; and reading it twice                           | not routes; and the read removes nothing (AC10)                                                              | `happy`                | _is a report and offers no way to act on it_                           |
| S10 | Paging, and an empty result                                                           | a 200 with correct metadata, never a 404                                                                     | `list`                 | _pages, and an empty result is a 200_                                  |
| S11 | A guest, a customer, and an operator without `media:manage`                           | 401, 401, 403                                                                                                | `unauth` · `forbidden` | two named cases                                                        |
