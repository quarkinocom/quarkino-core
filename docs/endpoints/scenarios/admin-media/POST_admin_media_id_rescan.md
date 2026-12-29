---
id: POST /admin/media/{id}/rescan
auth: admin
feature: "—"
permission: media.edit
test: test/endpoint/admin/media-rescan.test.ts
dependsOn:
  - POST /admin/media/
settings:
  - media_scan_enabled
i18n: n/a
notes: "Back to PENDING, through the upload's own queue. Withheld from everybody until the verdict."
---

# POST /admin/media/{id}/rescan — scenarios

- **Auth:** admin · **Permission:** `media.edit`
- **Depends on:** `POST /admin/media/`
- **Test:** `test/endpoint/admin/media-rescan.test.ts`

A scanner that was away for a day leaves files `FAILED`, and files that came while checking was off are
`SKIPPED`. Both had one way out: upload them again.

| #   | Given / When                     | Then                                                                                           | Class              |
| --- | -------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------ |
| S1  | 🔴 a `FAILED` file               | 202, `PENDING` with the old verdict cleared; one scan queued; audited with the state it was in | happy + round-trip |
| S2  | 🔴 a `SKIPPED` file              | the same                                                                                       | happy              |
| S3  | `PENDING`, `CLEAN`, `INFECTED`   | 409 `media.rescan_not_needed`, `details.status`; nothing changes                               | conflict           |
| S4  | 🔒 scanning is off               | 409 `media.scanning_off`; a failed file stays withheld, as "not checked" would be served       | conflict           |
| S5  | two at once                      | 202 and 409; one scan                                                                          | conflict           |
| S6  | the queue cannot be reached      | 202, `PENDING`; the hourly pass queues it                                                      | happy              |
| S7  | 🔒 another organisation's file   | 404 `media.asset_not_found`                                                                    | ownership          |
| S8  | an operator without `media.edit` | 403                                                                                            | forbidden          |
| S9  | no session                       | 401                                                                                            | unauth             |

**Not applicable:** `validation` beyond the path (there is no body), `list`, `locale`.
