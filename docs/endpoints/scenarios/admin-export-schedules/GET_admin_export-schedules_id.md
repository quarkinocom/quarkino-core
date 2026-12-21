---
id: GET /admin/export-schedules/{id}
auth: admin
feature: scheduled_exports
test: test/endpoint/admin/export-schedules.test.ts
dependsOn:
  - POST /admin/export-schedules/
settings: []
i18n: n/a
notes: "Three reasons to be absent and one answer — a message naming which of the three would restore the oracle the 404 exists to close."
---

# GET /admin/export-schedules/{id} — scenarios

- **Auth:** admin holding the exporter's own grant · **Test:** `test/endpoint/admin/export-schedules.test.ts`

## 🔴 Three reasons to be absent, one answer

A schedule can be unreadable for three unrelated reasons: the id does not exist, it belongs to another
organisation, or its exporter is one this caller may not run. The third is the interesting one — its
filters and its column set **describe a file the caller has no access to**, so reading the schedule is
reading part of the export.

All three are a 404. Asserting that each is 404 is not the property; the property is that they are the
**same** 404. `S7` compares the three bodies, because a message reading "you may not read a schedule
for that exporter" satisfies every status-code assertion while telling a caller exactly which of the
three walls they hit. Changing only the message key on the exporter branch reddens it.

The suite already asserts the third case is a 404. What it could not say is that the three agree.

## Why a stopped schedule has to say so on this surface

A standing instruction that simply goes quiet is the failure `disabledAt` and `disabledReason` exist
to prevent — the operator downstream keeps acting on a file they believe is still arriving. `S8`
reads a live schedule, disables it with a reason, and reads it again, so the pair is asserted as a
transition rather than as a nullable field that happens to be populated.

The destination on this read is a **label and a kind**. A schedule read is not a way round the
destination surface, so the endpoint and the credential fingerprint are both absent, and the body is
checked for a secret-box envelope as well as for the field names.

| #   | Given / When                                                 | Then                                                          | Class     |
| --- | ------------------------------------------------------------ | ------------------------------------------------------------- | --------- |
| S7  | an invented id, another organisation's, an exporter withheld | 404 three times, byte-identical bodies                        | notfound  |
| S7  | the owner's own schedule                                     | 200 — so the three above are refusals, not an empty surface   | happy 200 |
| S8  | a live schedule, then the same one disabled with a reason    | `isEnabled`, `disabledAt` and `disabledReason` all carried    | contract  |
| S8  | the destination on the read                                  | exactly `{id, label, kind}`; no endpoint, no credential shape | pii       |
| S14 | no credential                                                | 401                                                           | unauth    |
| S15 | `?locale=fa`, `?bogus=1`                                     | accepted — no querystring schema on this route                | contract  |

**Not applicable:** `validation` — the only input is a path parameter bounded at 64 characters, and an
id that does not match is `S7`. `forbidden` — this surface answers 404 rather than 403 by design, which
is the whole of `S7`. `conflict`, `round-trip` — read-only. `locale`, `list`, `ratelimit` as for the
create.

**Perf:** pending — the coordinator benches per area after merge.

## Round 2 of #7

The open uses the same organisation reach as the list (F-566): a caller holding `export_destinations.list:all_orgs` opens a schedule of another organisation that the list shows. `PATCH` and `DELETE` stay inside the caller's own organisation. Asserted in `test/integration/export-schedules.test.ts`.
