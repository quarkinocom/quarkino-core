---
id: POST /admin/upload-policies/{id}/regenerate
auth: admin
feature: "—"
permission: media.config
test: test/endpoint/admin/upload-policy-endpoints.test.ts
dependsOn:
  - "POST /admin/upload-policies/"
settings: []
i18n: error messages only
notes: "The only endpoint in this bundle no test reached. Queued and answered 202 — the dedupe is the jobId, so two clicks are one job, and a call count cannot see that."
---

# POST /admin/upload-policies/{id}/regenerate — scenarios

- **Auth:** admin, `media.config` · **Test:** `test/endpoint/admin/upload-policy-endpoints.test.ts`

## Scenarios

| #   | class     | actor          | expectation                                                                         |
| --- | --------- | -------------- | ----------------------------------------------------------------------------------- |
| S1  | happy     | `media:manage` | 202; queued, and the answer says how much work it is                                |
| S2  | 🔴 happy  | `media:manage` | 202 twice is the SAME job, not a second pass                                        |
| S3  | notfound  | `media:manage` | 404, and nothing is queued                                                          |
| S4  | forbidden | without media  | 403, and nothing is queued                                                          |
| S5  | audit     | `media:manage` | 202; one `upload_policy.regenerate` row with the actor, the policy and `assetCount` |

This endpoint is the one the bundle's "Current state" line calls reached by nothing, and it was.

## 🔴 S2 — asserting the id, not the call count

BullMQ de-duplicates on the job id, and the handler builds it as `regenerate:{policyId}`. A second
click while the first is still queued is therefore the same job rather than a second pass over the
same library — which matters because the work is a sustained CPU load over thousands of images.

The assertion is on the **ids** the queue was called with, not on how many times it was called. Two
calls carrying one id is exactly the intended behaviour, so a count cannot distinguish it from two
calls carrying two ids — the very thing that would double the work. Sabotage: appending a timestamp
to the job id reddens S2 alone and nothing else.

S3 and S4 both assert that nothing was enqueued. A 404 or 403 that queues the job anyway would still
answer correctly and still do the work.
