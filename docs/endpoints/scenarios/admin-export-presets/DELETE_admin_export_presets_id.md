---
id: DELETE /admin/export-presets/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/export-presets.test.ts
dependsOn:
  - POST /admin/export-presets/
  - POST /admin/auth/login
settings: []
i18n: n/a
notes: "Deliberately not idempotent — a 204 for a preset that is not there would be the same answer somebody else's id gets."
perf:
  notBenchable: "deleting is not idempotent — after the first request every other one measures the 404"
---

# DELETE /admin/export-presets/{id} — scenarios

- **Auth:** admin · **Permission:** none beyond being an administrator; the owner is the session
- **Test:** `test/endpoint/admin/export-presets.test.ts`

## 🔴 The second delete is a 404, and that is the right answer here

An idempotent 204 is the usual choice and it is the wrong one on this surface. This route's 404 has
to carry two statements at once — "it is gone" and "it was never yours" — because those must be
indistinguishable. A 204 for a row that is not there would make the second statement distinguishable
from the first by anybody willing to try twice.

So S1 asserts the second attempt is a 404, and S2 asserts another operator's id gets a body identical
to an id that never existed **and** leaves their row alone. The second half matters: a refusal that
deleted first and refused afterwards would pass a status-code assertion.

## A deleted preset does not damage a job that cited it

`columnKeys` on the transfer job holds the **resolved** list, never the preset id, so a file stays
explainable after the preset is gone. That is asserted where it can fail — on the export path, in
`export-presets.test.ts` → **"records the RESOLVED columns on the job, never the preset id (AC9,
AC12)"**, by deleting the preset and re-reading the job — and is not repeated here. Credited by
title rather than by path, so the credit is greppable if that test goes away.

## Scenarios

| #   | Given / When                                              | Then                                                                                              | Class      |
| --- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ---------- |
| S1  | 🔴 A preset is deleted, then deleted again                | 204 with an empty body; the row is gone and the list is empty; the second attempt is 404, not 204 | round-trip |
| S2  | 🔴 Another operator's id, and an id that was never issued | 404 for both, compared byte for byte, and the other operator's row survives                       | ownership  |
| S3  | No session; a signed-in customer                          | 401; 403                                                                                          | unauth     |

**Not applicable.** `happy` is S1's first half. `validation` — the only input is the path parameter,
whose `maxLength: 64` is asserted on the `GET /{id}` document against the same declaration.
`forbidden` — there is no 403 on this surface. `notfound` is folded into S1 and S2 for the reason
above. `conflict` — a delete has none. `feature-gate` — not behind a flag. `locale` — no content.
`list` — a single row. `pii` — a 204 carries no body. `ratelimit` — not metered.

## Perf

`notBenchable` — deleting is not idempotent, so after the first request every other one measures the 404.
