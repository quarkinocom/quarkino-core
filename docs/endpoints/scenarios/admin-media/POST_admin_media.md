---
id: POST /admin/media/
auth: admin
feature: "—"
test: test/endpoint/admin/media-library.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "Sniffs the bytes, never the declared type. #923 closed: a truncated but genuine image passes the sniff and the dimension guard and fails in the encoder — now a 422 of its own, with the original written last and every rendition cleaned up."
perf:
  notBenchable: "each request encodes four renditions and writes five objects — a load test measures libvips and the bucket, not the endpoint"
---

# POST /admin/media/ — scenarios

- **Auth:** admin · **Permission:** `media.create`
- **Test:** `test/endpoint/admin/media-library.test.ts`

## Everything is decided by the bytes, and the order the decisions are made in is the design

`enforcePolicy` runs three steps and the sequence is load-bearing, which the source says out loud: the
cheap outer size check first, because anything past it has already cost memory; the content sniff
next, because every check after it must be made against what the file _is_; then the per-kind cap,
because the kind is not knowable until the sniff has happened.

That produces two different refusals for "too big", and they are not interchangeable:

| Over                                               | Refused by                             | Answer                                                     |
| -------------------------------------------------- | -------------------------------------- | ---------------------------------------------------------- |
| the per-kind cap (`kindMaxBytes[IMAGE]`)           | the service, after the sniff           | `422 MEDIA_TOO_LARGE`, naming the policy's own limit in MB |
| the outer ceiling — `max(maxBytes, …kindMaxBytes)` | the multipart parser, before buffering | `413 MEDIA_TOO_LARGE`, naming the ceiling that applied     |

The second was correct engineering with a wrong envelope — the parser's own untranslated English under
a 400's code, on a 413 the route did not declare. **#924, repaired in W7.7.** The abort stayed exactly
where it was, because the alternative — reading the bytes to measure them — is worse than any
envelope; only the answer changed. The code is `MEDIA_TOO_LARGE`, the same one the per-kind 422 uses,
because the two are one fact to a caller with one remedy and the STATUS is what distinguishes them.
The message names the ceiling that actually applied: the controller records what it narrowed the
parser's limit to, so the number is the policy's and not the plugin's 200 MB. S6 asserts the repair in
`fa` and in `en`, and asserts the per-kind 422 in the same scenario so a fix that swallowed the inner
refusal would redden.

🔴 **A fixture that lowers every cap tests the wrong one.** The outer ceiling is the _maximum_ over
`maxBytes` and every kind's cap, so setting them all low makes the parser fire first and the per-kind
path is never reached. To test the per-kind cap, lower `kindMaxBytes.IMAGE` and leave `VIDEO` at its
200 MB. This document is written down because the first version of S5 measured the multipart limit and
called it the policy's.

## The one input that gets past every guard

A **truncated** PNG has the magic bytes, so the sniff passes; and an intact IHDR, so
`sharp(...).metadata()` returns a width and a height and the guard right there passes too. The bytes
only run out inside the first rendition's encoder — which used to happen **after** the original had
been written to storage.

The result was a `500`, no `Asset` row, and one orphaned object that nothing could ever find: the
orphan report counts asset rows, and says so in its own `definition` field, deliberately, because the
export and import engines write objects with no row on purpose. Every retry of the same broken file
added another copy.

That is **#923**, closed. Two changes, and they answer two different halves:

- The decode failure is its own `422 MEDIA_UNSUPPORTED` — `media.image_undecodable`, told apart from
  the sniffer's `upload.content_mismatch` because the remedies differ: send it again, rather than
  convert it. Only the decode is wrapped; a storage outage on the next line is still a 500, because a
  `catch` that gives every error a client status is the defect one task earlier fixed (#968).
- The original is written **last**, after every rendition has decoded, and every rendition key a call
  wrote is removed if a later one throws. Ordering handles the common case, cleanup handles the case
  ordering cannot reach — and each has its own assertion, because the endpoint scenario passes with
  the cleanup deleted (see `test/unit/image-pipeline-cleanup.test.ts`).

The contrast that makes S3 sharp is S2: bytes that are not an image at all get a clean
`422 MEDIA_UNSUPPORTED` too, with a different sentence.

## Dedupe is per (bytes, policy), and the key is the checksum

Re-uploading identical bytes returns the existing asset rather than a second row (#739: one asset per
bytes _and_ policy, so two policies may hold one object with different privacy). The object key is
content-addressed, which is also why `deleteMedia` counts other assets with the same checksum before
removing anything — two rows can share bytes, and deleting the object because one of them went is how
the other one breaks.

## Not applicable

- **ownership** — an admin surface with no per-actor scoping; the capability is the whole guard.
- **feature-gate**, **ratelimit**, **list**, **locale** — no flag, no limiter here, not a collection,
  and nothing in the payload is translatable.

## Scenarios

| #   | Given / When                                                                                  | Then                                                                                                                        | Class                       |
| --- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| S1  | A real PNG                                                                                    | 201; an `Asset` row with kind `IMAGE`, the dimensions read from the bytes, four named variants, and five objects in storage | `happy` · `round-trip`      |
| S2  | An SVG, then a second real PNG                                                                | 201 each; the SVG is sanitised, stored as `image/svg+xml`, kind `SVG`, with **no** variants                                 | `happy` · `round-trip`      |
| S3  | A genuine PNG truncated to a third of its bytes                                               | 422 `media.image_undecodable`, no row, and **nothing in the bucket** (#923 closed)                                          | `validation` · `round-trip` |
| S4  | Bytes that are not an image, declared `image/png`; then a real PNG declared `application/pdf` | `422 MEDIA_UNSUPPORTED` both — the declared type is never believed                                                          | `validation`                |
| S5  | An image over `kindMaxBytes.IMAGE`, the outer ceiling left high                               | `422 MEDIA_TOO_LARGE` naming the policy's limit; no row, nothing in storage                                                 | `validation`                |
| S6  | A file over the outer ceiling                                                                 | `413` with a 400's code and the parser's raw string (#924); no row                                                          | `validation`                |
| S7  | The same bytes uploaded twice                                                                 | one row, one set of objects — the second returns the first asset                                                            | `conflict`                  |
| S8  | The 201 body, and the DTO behind it                                                           | no `storageKey`, no bucket URL, no credential — asserted on the mapper as well as on the wire                               | `pii`                       |
| S9  | No cookie, then a garbage token                                                               | 401 both; no row                                                                                                            | `unauth`                    |
| S10 | An admin holding `content:manage` only                                                        | 403; no row                                                                                                                 | `forbidden`                 |
| S11 | A request with no file part                                                                   | 400 in the envelope, not 500                                                                                                | `validation`                |
