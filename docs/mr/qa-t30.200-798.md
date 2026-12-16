# T30.200 — Support-visit review

Endpoint QA for the two `/admin/support-visits` routes. Two scenario documents, one endpoint test file,
24 scenarios of which 2 are skipped against filed defects. No file under `src/` changed.

Closes #798.

## Two defects, and the second one is the more interesting

🔴 **#949 (high) — the audit log's `metadata` is emptied on the wire, on both endpoints that read it.**
Every act arrives as `metadata: {}`. The column is written correctly; nothing that serves it can show
it. Measured on this surface and on `GET /admin/audit-logs`, which carries the identical declaration:

```ts
metadata: { type: ["object", "array", "string", "number", "boolean", "null"] },
```

A union `type` with no `properties` and no `additionalProperties` gives fast-json-stringify nothing to
write for an object. The working idiom is one line away in the taxonomy schemas
(`{ type: "object", additionalProperties: true }`).

**This is a third shape beside the two an unnetted-response sweep looks for**, and it is worth the
census knowing about: a property declared `{}` passes everything, `additionalProperties: true` passes
everything, and a union `type` array passes **nothing**. It is the inverse of a leak — a silent
emptying — and it looks more explicit than either of the others while doing the most damage. What is
lost is the audit record's evidentiary content on the only paths that serve it: which field support
changed, which version somebody published. An incident review reads a list of verbs with no objects.

🔴 **#951 (medium) — sorting visits by volume drops every filter and miscounts the total.**
`?sort=-recordsRead&operatorId=A` returns operator B's visits, with `total` counting every row in
`support_visit_stats`. The volume branch is taken before the contract resolves and queries the counters
with no `where` at all, so `operatorId`, `subjectId`, the date range and `dateCalendar` are silently
dropped.

The inversion itself is right — the ordering lives on another table and sorting a page in memory would
return whichever heavy visits happened to be recent — and the doc comment argues for it well. What is
missing is the filters travelling into it. The second half is why this is medium rather than low: the
visits this path omits are the ones with **no counter row**, which is the set where read-recording
failed, and "show me the heaviest visits" is how somebody goes looking for a visit that looks wrong.

Neither is fixed here. One is a response-contract change across two endpoints, the other is shared
query logic; rule 4 puts both outside a QA bundle. Two scenarios are `skip`ped with the issues linked,
and both name the issue in their comment.

## What the bundle asserts that the existing suite does not

`test/integration/support-visit-review.test.ts` drives the real impersonation route and is a good
suite: two visits minutes apart not merging, the act outside a visit, the live visit, the empty visit's
recording note, the audit-grant refusal, the 404. Every one of those is **referenced** from the
scenario documents by block name rather than rewritten.

Visits are seeded here as audit rows instead of driven through the route, and that is the cheaper half
of the pair on purpose: a visit _is_ its audit rows, the integration suite already proves the route
writes them, and seeding lets a scenario build shapes a live visit cannot be asked for — a visit whose
start row is missing, a visit with twenty-five acts, a visit whose counters were never written.

| Endpoint                              | Scenarios | Added                                                                                                                                                                                                    |
| ------------------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/support-visits/`          | 12        | page meta, paging bounds, the bad sort naming its alternatives, the closed querystring, the **null** volume, `supervision:read` refused by name, the 401/401/403 split, the key set, the volume ordering |
| `GET /admin/support-visits/{visitId}` | 12        | the boundary rows excluded from the act list, paging with real meta, the closed querystring, the id length bound, a visit with no start row, the act's key set                                           |

## Three things recorded because the opposite reading is plausible

- **`volume: null` is not a zero.** A visit that read nothing and a visit whose recording failed are
  the same shape, and a zero would assert the first. Returning zeros instead of null reddens exactly
  one scenario.
- **The recording note is on every LIST row, not only on the detail.** A reviewer scanning counts may
  never open a visit, so the sentence that says what a zero means has to sit beside the zero. Flipping
  `reads` to true reddens the list and the detail together.
- **`supervision:read` is refused by name**, with a role minted to hold exactly it. Asserting that a
  string is absent from a catalogue proves nothing about a gate; passing the gate or failing it is the
  only assertion that can tell the two apart.

## Every 🔴 scenario was proved able to fail

Ten sabotages, each at an anchor asserted unique, each restored with `git checkout -- <path>` and the
tree verified clean after every one.

| #   | What was broken                                                | What went red                                      |
| --- | -------------------------------------------------------------- | -------------------------------------------------- |
| 1   | the detail groups by `impersonatorId` instead of the visit id  | detail S3 — two visits five minutes apart merge    |
| 2   | the detail also matches the operator's own acts                | detail S4 — work outside any visit appears         |
| 3   | a visit nobody started answers with an empty document          | detail S7 and S8                                   |
| 4   | `live: !close` becomes `live: false`                           | list S6 — a running visit reads as ended           |
| 5   | a missing counter row becomes a row of zeros                   | list S7 — null and zero stop being different facts |
| 6   | the recording note claims reads are recorded                   | list S1 **and** detail S2                          |
| 7   | the boundary rows are no longer excluded from the acts         | detail S1, S2, S3, S4, S5 — five at once           |
| 8   | the `operatorId` filter is dropped from the list               | list S3                                            |
| 9   | the act list stops paging                                      | detail S5                                          |
| 10  | the summary spreads the raw audit row **and** the schema opens | list S10 and detail S11                            |

Sabotage 2 is worth a note: S4's claim has **no filter to remove**, because an act outside a visit
carries no visit id and is not in the range at all. The sabotage has to _add_ an `OR` on the operator —
which is exactly the shape a "show me everything this operator did" change would take.

Sabotage 10 is the two-layer case. Spreading the row into the summary alone is stripped by
`additionalProperties: false`; opening the schema alone has nothing extra to pass. Only both together
fail, so those two scenarios are a second floor under the claim rather than its guard. Said so in the
document, because a reader who assumed otherwise might delete one of the two.

## Fast check

| Command                               | Result                          |
| ------------------------------------- | ------------------------------- |
| `npm run typecheck`                   | clean, all four tsconfigs       |
| `npx vitest run test/endpoint/admin`  | 57 files, 914 passed, 2 skipped |
| `npx vitest run test/endpoint/_meta/` | 21 files, 146 passed            |

The file itself: 22 passed, 2 skipped.

`npm run gen:inventory` was run to validate the front-matter and reverted: both rows come back complete
(12 scenarios each, all ticks) and the generated files are the coordinator's.

No benchmark (rule 7); both endpoints are benchable reads and omit `perf`.

## Issues filed, scenarios skipped

| Issue                                                               | Severity | Scenario skipped |
| ------------------------------------------------------------------- | -------- | ---------------- |
| #949 — audit metadata emptied on the wire, both endpoints           | high     | detail S12       |
| #951 — the volume sort ignores every filter and miscounts the total | medium   | list S12         |
