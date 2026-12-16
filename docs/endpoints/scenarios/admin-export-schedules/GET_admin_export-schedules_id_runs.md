---
id: GET /admin/export-schedules/{id}/runs
auth: admin
feature: scheduled_exports
test: test/endpoint/admin/export-schedules.test.ts
dependsOn:
  - GET /admin/export-schedules/{id}
settings: []
i18n: n/a
notes: "It answers 'did it go', not 'give me the file' — an object key to look up at the far end, and deliberately no URL to fetch it with."
---

# GET /admin/export-schedules/{id}/runs — scenarios

- **Auth:** admin holding the exporter's own grant · **Test:** `test/endpoint/admin/export-schedules.test.ts`

## The absence of a URL is the design

Each firing carries its byte count and the object key it was written to, so an operator can find the
file where it landed. There is **no signed URL and no credential**, because a link here would be a
second way to read an export — outside the quota, outside the audit, and reachable by anybody who can
read a schedule.

`S12` asserts that as a shape rather than as two strings: the descriptor's key set is compared exactly,
the body is checked for any `http(s)://` at all, and for a secret-box envelope. A credential arriving
under a new field name satisfies a search for the old one.

## A failed run is not a disabled schedule

`FAILED` names a reason and leaves the schedule **enabled**: a network failure is not a permission
failure, and the next firing retries. The two live in one scenario because asserting the status
without asserting the schedule survived is the half that reads as complete and is not.

`S13` closes the other side: a caller who may not read the schedule gets a 404 here too, not an empty
list. An empty list would answer 200 and confirm the schedule exists, which is exactly what the read
next door refuses.

| #   | Given / When                           | Then                                                        | Class    |
| --- | -------------------------------------- | ----------------------------------------------------------- | -------- |
| S12 | two runs, one delivered and one failed | newest first; the exact nine-key descriptor                 | list     |
| S12 | the same body                          | no URL of any kind, no secret-box envelope                  | pii      |
| S12 | the failed run                         | a reason, and the schedule still enabled                    | contract |
| S13 | a caller whose exporter this is not    | 404, byte-identical to an invented id — never an empty list | notfound |
| S14 | no credential                          | 401                                                         | unauth   |

**Not applicable:** `validation` — no body and no declared querystring; the history depth is bounded by
the service rather than by a page size. `conflict`, `round-trip` — read-only. `forbidden` — 404 by
design, which is `S13`. `locale`, `ratelimit` as for the create.

**Perf:** pending — the coordinator benches per area after merge.
