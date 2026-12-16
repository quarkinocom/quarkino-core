# Runbook — the media scanner (M60 T60.6)

**What it prevents:** an instance serving malware it stored on somebody's
behalf. Uploads arrive from operators, from form submissions and from user
attachments; the product hands them back out over its own domain, with its own
headers, and a file it serves is a file it vouched for.

**What it can do wrong, which is why this document exists:** it can be
_believed_. An instance whose scanner has been misconfigured for a month, or
whose `clamd` has been unreachable since a deploy, must not have a library that
reads as clean.

---

## 🔴 `SKIPPED` is not `CLEAN`

Say this out loud before changing anything here.

| status     | means                                                                | servable? |
| ---------- | -------------------------------------------------------------------- | --------- |
| `SKIPPED`  | **nobody looked.** No scanner was configured when the bytes arrived. | yes       |
| `CLEAN`    | **a scanner looked and said it was fine.**                           | yes       |
| `PENDING`  | a scan is queued or in flight.                                       | no        |
| `INFECTED` | a scanner found something.                                           | no        |
| `FAILED`   | a scanner was supposed to look and could not.                        | **no**    |

`SKIPPED` and `CLEAN` are both servable and they are **not the same fact**. An
instance that has never enabled scanning is in exactly the state every instance
was in before this milestone, and refusing its whole library would be a feature
that breaks the product by existing. But an instance that turns scanning on next
year needs to be able to ask _which of my files has actually been examined_ —
and it can only ask that because the two were never collapsed.

Nothing in the system can write `CLEAN` except from a verdict a scanner
produced. The no-op scanner returns `SKIPPED`; it has no path to `CLEAN` at all.
That is a deliberate property and it is guarded: breaking it fails
`media-scan.test.ts` in two places.

**`FAILED` is not servable, and the asymmetry is the point.** A scanner that
could not answer is not the same as no scanner: something was supposed to look
and could not, and serving on that basis is failing open — turning the control
off precisely when it is malfunctioning.

---

## Enabling it

Three settings, all **instance-wide** (a tenant switching scanning off would be
switching it off for the instance's own storage and for every visitor the
instance is answerable for):

| setting              | default     | notes                                                           |
| -------------------- | ----------- | --------------------------------------------------------------- |
| `media_scan_enabled` | `false`     | explicitly `true` only. Absent, malformed, anything else — off. |
| `media_scan_host`    | `127.0.0.1` | where `clamd` listens.                                          |
| `media_scan_port`    | `3310`      | `clamd`'s TCP port.                                             |

Off is the default (D60.3). The failure mode of guessing "on" is an instance
whose library stops resolving the moment somebody mistypes a hostname.

**What happens the moment you enable it.** New uploads are created `PENDING`,
which is **not servable**, and become servable when a verdict arrives. Assets
that already existed keep whatever they have — almost always `SKIPPED` — and are
not rescanned. There is no backfill in this milestone; if you want one, it is a
job that walks `SKIPPED` assets and queues them, and it is not written.

**Verify before you trust it.** Upload one file and watch its `scanStatus` reach
`CLEAN`. An asset stuck at `PENDING`, or a run of `FAILED`, means the scanner is
not answering — and until you look, every new upload is silently unservable.

---

## The scan itself

Asynchronous, against a queue, never inside the request — a synchronous scan
does not survive large files or throughput. `clamd`'s `INSTREAM` protocol,
length-prefixed chunks with a zero terminator, 30-second timeout, four
concurrent scans.

The concurrency cap is backpressure and it is deliberate. An unbounded in-flight
count against `clamd` does not fail loudly; it degrades into timeouts, and a
timeout is recorded as `FAILED`, which from the outside looks exactly like a
scanner refusing files.

Five attempts with exponential backoff from 30 seconds. Only the **last**
attempt settles the verdict at `FAILED` — before that the asset stays `PENDING`
and unresolvable, which is correct, because a retry is still coming.

---

## What to do with an `INFECTED` row

1. **Do not fetch it to check.** It is already unservable on every path; the
   serving rule (`src/services/media/scan/resolution.ts`) is the one place that
   decides, and all four readers go through it.
2. `media.scan.infected` fires with the asset id and the scanner's own detail
   string in `scanDetail`. That string is the scanner's, not ours.
3. Find out **who uploaded it and what it was attached to** before deleting
   anything. An infected file arriving through a public form is a different
   event from one arriving from an operator's account, and the second one is an
   incident about the account.
4. Deleting the asset removes the object as well as the row. There is no
   quarantine bucket in this milestone; the record that it existed is the
   `INFECTED` row, so if you need that record, keep the row and delete nothing.

## What to do about `ops.media_scan.failing`

It fires after **five consecutive** `FAILED` verdicts. A single failure is a
network blip, and alerting on one trains people to ignore the alert; a run of
them means the scanner is down.

A scanner that is down is quietly making **every new upload unreachable**, which
is the thing worth interrupting somebody for. Check `clamd` first — reachable on
the configured host and port, and not out of memory, which is how it usually
fails. If it will be down for a while, the honest options are to fix it or to
set `media_scan_enabled` to `false`; the second one means new uploads record
`SKIPPED` and are served, and it is a decision, not a workaround.
