---
id: PATCH /admin/reports/annotations/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/report-drill-through-endpoints.test.ts
dependsOn: ["POST /admin/reports/{key}/annotations"]
settings: []
i18n: error messages only
notes: "The author's note and nobody else's — Remark's rule, unchanged. The 400 set and the 404-for-unknown are asserted through the route; the ownership and cross-organisation rules are covered against the service."
---

# PATCH /admin/reports/annotations/{id} — correcting your own note

- **Tier:** 3 · **Auth:** admin (the report's own permission, and the author's own note)
- **Test:** `test/endpoint/admin/report-drill-through-endpoints.test.ts`
- **Also covered by:** `test/integration/report-annotations.test.ts` — _"refuses editing and deleting
  somebody else's, too"_, _"lets a colleague who may run the report read the note but not edit it"_,
  and _"hides another organisation's note behind a 404, not a 403"_

## What AC 5 asks for, and where it already holds

AC 5 — editing or deleting another organisation's annotation is a **404**, the same answer a made-up id
gives — is asserted in the existing suite, in the direction that matters: a foreign note is hidden
behind a 404 rather than a 403, so the id space cannot be probed. That is not repeated here.

Worth recording next to it, because this lane measured the opposite on a neighbouring surface: on the
admin **order** endpoints the same class of by-id handler is **not** narrowed by organisation at all
(#1052 — a foreign operator can read and write another organisation's orders). The annotation handlers
resolve the organisation through `actorFrom(request)` and narrow on it. Two surfaces in one admin, one
of them doing this correctly.

## The round-trip is the stored row, not the response

S1 asserts the response **and** reads the `Remark` back. A 200 echoing the submitted text is what an
endpoint that wrote nothing also returns.

| #   | Given / When                          | Then                                     | Class              |
| --- | ------------------------------------- | ---------------------------------------- | ------------------ |
| S1  | the author corrects their own note    | 200; the stored row carries the new text | happy + round-trip |
| S2  | an id that does not exist             | 404                                      | notfound           |
| S3  | 🔴 an empty body; an undeclared field | **400** ×2; the stored text unchanged    | validation         |
| S4  | no cookie; a garbage token            | 401; 401                                 | unauth             |

**Not applicable:** `list`, `feature-gate`, `ratelimit`, `conflict`, `pii`.
`ownership` and `forbidden` — covered against the service, in both the author and the organisation
directions.
