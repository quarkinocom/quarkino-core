---
id: GET /admin/submissions/{id}/files/{assetId}
auth: admin
feature: forms
test: test/endpoint/admin/submission-files.test.ts
dependsOn:
  - GET /admin/submissions/{id}
settings: []
i18n: n/a
notes: "F-222. The only way an operator opens a file a visitor attached to a lead; the policy `form_file` is private, so the public proxy answers 404 for it."
perf:
  notBenchable: "streams a private object from storage; the cost is the object, not the route"
---

# GET /admin/submissions/{id}/files/{assetId} — scenarios

- **Auth:** admin · **Permission:** `submissions.view` · **Feature:** `forms`
- **Depends on:** `GET /admin/submissions/{id}`
- **Test:** `test/endpoint/admin/submission-files.test.ts`

## What the route is for

A form question of type FILE collects a visitor's file, and the upload policy `form_file` is private
(F-222): the public `/media/{id}` proxy answers 404 for it. Before this route the lead's detail held
an asset id and nothing in the panel opened it. The detail now names each file (`file.name`,
`mimeType`, `sizeBytes`, `downloadUrl`) and this route streams it as a forced attachment.

There is no ticket to mint. The request itself is the proof: the session, the permission, the
organisation of the lead and that the asset is one of the lead's own FILE answers are all checked on
every call, so a link that escapes is no use without a session, and nothing is stored to expire.

## Who must not get the bytes

Each is a separate scenario, because each is a separate way of getting the check wrong:

- another organisation's operator — the lead is read through the acting organisation, so the answer
  is the same 404 as a lead that does not exist;
- an operator without `submissions.view`, and an anonymous caller — 403 and 401;
- a file of another lead requested through this lead's address, or an asset that is no lead's at all
  — 404, because the asset must be named by this lead's own answers;
- a file the scan did not clear (`INFECTED`, `FAILED`) — 404: the audience being authorised does not
  make the bytes safe.

Every successful opening is recorded as `form_submission.file_downloaded` with the operator.

## Not applicable

- **round-trip**, **conflict**, **validation**, **ratelimit**, **list**, **locale** — a read of one
  stored object; nothing is written but the audit row.

## Scenarios

| #   | Given / When                                                                  | Then                                                                                | Class       |
| --- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ----------- |
| S1  | A file uploaded through the form, the lead opened, its `downloadUrl` followed | 200, the visitor's bytes as an attachment; `/media/{id}` answers 404; one audit row | `happy`     |
| S2  | Another organisation's operator, on the lead and on its file                  | 404 and 404                                                                         | `forbidden` |
| S3  | An operator without the leads permission; anonymous; a garbage cookie         | 403; 401                                                                            | `unauth`    |
| S4  | A file of lead A through lead B; an asset that belongs to no lead             | 404 both                                                                            | `notfound`  |
| S5  | A file whose scan verdict is `INFECTED` or `FAILED`                           | 404; nothing streamed                                                               | `forbidden` |
| S6  | 🔴 the audit row cannot be written                                            | 503 `form.submission_file_not_recorded`, no byte; the next read opens it            | failure     |
