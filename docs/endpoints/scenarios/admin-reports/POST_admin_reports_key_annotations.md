---
id: POST /admin/reports/{key}/annotations
auth: admin
feature: "—"
test: test/endpoint/admin/report-drill-through-endpoints.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "The note is a Remark against a composed period key, not a row of its own. The 400 set is asserted here because the existing suite reaches this route through six injects across 27 scenarios and none of them is a malformed body."
---

# POST /admin/reports/{key}/annotations — a note against one period of a report

- **Tier:** 3 · **Auth:** admin (the report's own permission)
- **Test:** `test/endpoint/admin/report-drill-through-endpoints.test.ts`
- **Also covered by:** `test/integration/report-annotations.test.ts` — 27 scenarios, of which six make
  an HTTP request

## What is already tested, and is not tested again

The design properties all live there and all of them matter more than anything below: the note is
stored as a `Remark` carrying the composed period key and adds no table of its own; it survives a hard
re-run, a cache flush and the report's definition being replaced; the intersecting read returns every
period overlapping the window in one query; the gate is the report's own permission, on read and on
write, **sabotage-verified on an unscoped report where nothing else would refuse**; and pinning and
threading are `Remark`'s rather than a second implementation.

This document adds the request surface: the status classes, and the round-trip through the endpoint
rather than through `createReportAnnotation`.

## The closed schema is the control, and it is worth three assertions

S2 sends an empty `body`, a `granularity` of `fortnight`, and an undeclared `authorId`. Each is
**400 `REQUEST_VALIDATION`**, and the route declares 400 — unusually for this admin, and correctly.

The third is the one that matters beyond the status. `authorId` is not a field the route takes: the
author comes from `actorFrom(request)`. A body property the route accepted and ignored would be a note
attributed to somebody who did not write it, which is the whole value of the feature — _"this spike was
the press feature", written once and found by whoever reads the same month next year_, is worth
nothing if the byline can be posted by the caller.

Sabotaged by opening `createReportAnnotationBodySchema` to `additionalProperties: true` with its
`required` list dropped: the scenario goes red.

## Every refusal is asserted to have written nothing

S2, S3 and S4 all count `Remark` rows afterwards. A 400, a 404 or a 401 that had already written would
be the same status.

| #   | Given / When                                      | Then                                | Class              |
| --- | ------------------------------------------------- | ----------------------------------- | ------------------ |
| S1  | a valid note against a month                      | 201; the row is readable back by id | happy + round-trip |
| S2  | 🔴 empty body; an unknown granularity; `authorId` | **400** ×3; nothing written         | validation         |
| S3  | an unknown report key                             | 404; nothing written                | notfound           |
| S4  | no cookie; a garbage token                        | 401; 401; nothing written           | unauth             |

**Not applicable:** `list`, `ownership`, `feature-gate`, `ratelimit`, `conflict`, `pii`.
`forbidden` — there is no 403 on this surface to cover. Since wave 4 (#998) the report-permission
gate answers the **same 404 as S3**: `listReports` publishes only the definitions a caller's grants
cover, and this route is reachable with a GET, which made it the cheapest way to recover the rest.
The gate is covered against the service, including the unscoped-report case that nothing else would
refuse, and the byte-identity of the two refusals is asserted there.

## Round 2 of #7

The period is checked (F-570): two real days, `periodEnd` not before `periodStart`, and `periodStart` the first day of a period of the granularity in either report calendar. Each refusal is a **422** `VALIDATION_FAILED` naming `periodStart` or `periodEnd`, with a sentence, and writes nothing.
