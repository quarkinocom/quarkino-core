# Runbook — the upload-grant sweep (M60 T60.5)

**What it prevents:** an instance paying, month after month, to store objects
that were uploaded to a grant nobody ever confirmed. A browser can post a
gigabyte to a signed grant and then close the tab; without this job that object
sits in the bucket with no asset row, no owner and no expiry, and nothing in the
product will ever mention it again.

**What it can do wrong, which is why this document exists:** it is the **only
job in the system that deletes bytes**. Every other cleanup deletes rows.

---

## It is NOT the orphan report, and the two are easy to confuse

`src/services/media/orphans.ts` already existed and answers a different
question. Read this table before changing either.

|              | the sweep (`upload-grant-sweep.service.ts`)           | the orphan report (`orphans.ts`)        |
| ------------ | ----------------------------------------------------- | --------------------------------------- |
| asks         | "was this grant ever confirmed?"                      | "does any record still use this asset?" |
| corpus       | `UploadGrant` rows past their expiry, still `PENDING` | `Asset` rows with no inbound usage      |
| derived from | **grant rows**                                        | **asset rows**                          |
| deletes      | the object, then marks the grant `SWEPT`              | nothing — it reports                    |
| runs         | hourly, from a worker                                 | on request                              |

**Neither is derived from a bucket listing, and neither may become so.** M42's
transfer engine writes export files under `exports/` that are deliberately not
assets (D42.5). Anything built on "objects with no asset row" would call those
orphans and delete somebody's export.

### The case that is in BOTH populations

A grant that was **confirmed**, whose asset was then **never attached to
anything**, is:

- not swept — the sweep's corpus is `PENDING` grants, and this one is
  `CONFIRMED`;
- reported by the orphan report — nothing uses the asset.

That is correct in both instruments and it surprises people. The upload
succeeded; a person made a file and did not use it. It is a librarian's problem,
not a leak, and the orphan report is where it belongs.

---

## What it will never delete

**A key that any live asset still holds.** Keys are content-addressed
(`media/<sha256>.<ext>`), so an abandoned grant's key is the **same key** as a
confirmed upload of identical bytes. Deleting it would strip a live asset of its
original for a record that did nothing wrong.

`storageKeyIsLive()` is the check, and it deliberately reads **across every
organisation**. That is the one place in this codebase where narrowing a read by
organisation would be the leak rather than the fix: a narrowed read would answer
"nothing here" for another tenant's live asset, and the sweep would then delete
the object out from under it.

A grant whose key is live is marked `SWEPT` **without** the object being
removed. That is not a failure — the grant is settled and the bytes belong to
somebody else now.

---

## Reading a run

The job logs one line per run with the counts:

| field        | meaning                                                                       |
| ------------ | ----------------------------------------------------------------------------- |
| `considered` | grants past their expiry that were still `PENDING`                            |
| `deleted`    | objects actually removed from storage                                         |
| `kept`       | grants settled without deleting, because a live asset holds the key           |
| `failed`     | storage refused the delete; the grant stays `PENDING` and is retried next run |

**A large run raises `ops.upload_sweep.large`** at 100 candidates. That is not an
error and it does not mean anything is broken. It means a hundred uploads were
started and abandoned in one window, and the usual causes are worth knowing:

- a client bug — a form that mints a grant on focus rather than on submit;
- a network path that fails between the browser and the bucket, so grants are
  minted and nothing is ever posted;
- somebody testing.

**`failed` above zero for two runs running is the one to act on.** Storage is
refusing deletes, the objects are accumulating, and the grants will keep being
reconsidered every hour.

### The grace window

`upload_grant_sweep_grace_hours`, default **24**, floored at **1**. A value
below the floor is clamped **up** and the clamp is logged: the setting exists so
an operator can be more cautious, and a zero would mean sweeping a grant the
moment it expired, while a browser might still be mid-upload against it.

It is an **instance-wide** setting and deliberately not per-organisation — a
tenant lowering it would be shortening the window in which everybody else's
in-flight uploads are safe, on the instance's own storage.

---

## Turning it off

There is no switch. Stop the worker (`src/lib/queue/workers/upload-grant-sweep.worker.ts`)
if you must, and understand what accrues while it is stopped: abandoned objects,
at whatever rate your clients abandon them, on your bill. The grants themselves
are purged on the ordinary retention schedule after 90 days, so a long enough
outage leaves objects whose grant rows are **gone** — and those are then
invisible to this job forever. They become the orphan report's problem, and the
orphan report does not delete.
