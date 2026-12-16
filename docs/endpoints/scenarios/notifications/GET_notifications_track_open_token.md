---
id: GET /notifications/track/open/{token}
auth: public
feature: "—"
test: test/endpoint/notifications/tracking.test.ts
dependsOn: []
settings:
  - notifications_tracking_base_url
i18n: n/a
notes: "🔴 An oracle that must not exist. A forged token gets the same bytes and the same headers as a real one."
perf:
  notBenchable: "a pixel signed over one sent message: the first request records the open and every other one is the duplicate the unique key absorbs, so a load test measures the repeat"
---

# GET /notifications/track/open/{token} — scenarios

- **Auth:** public
- **Test:** `test/endpoint/notifications/tracking.test.ts`

## The only interesting property is sameness

This endpoint is public, unauthenticated, and fetched by software nobody controls. Nothing an
attacker wants from it is in the image. What they want is confirmation that a particular message
reached a particular person, and every way of being helpful gives it to them: a 404 for an unknown
token, a different cache header, a body that says why.

So the scenarios are not about the pixel being correct. They are about a forged, malformed and
unknown token producing **the same response** as a real one — status, headers and bytes — and the
assertion is a comparison between two live responses rather than two expectations that happen to
agree today. The failure being guarded against is somebody adding a reason to one of them next year.

## What "the same headers" can honestly mean

Two headers cannot match between any two successive requests: the clock, and the rate limiter's own
remaining-count. Excluding them is the risky part of an oracle test, because anything excluded is
somewhere a difference could hide — and the header where the oracle lives is exactly the one a
convenient exclusion would cover.

So nothing is excluded. S2a first establishes, from two requests with the **same valid token**, which
headers move at all; S2 then requires the valid-versus-forged difference to be bounded by that same
set. The exclusion is derived from measurement rather than asserted, and a new header that varied
with the token would break the bound.

This is what caught sabotage K2: adding a single `x-tracked: 1` header on the real-token path — no
status change, no body change — turns S2 red.

## Once per delivery, and why the outcome is not the assertion

An open must be recorded once however many times the pixel is fetched, because a mail client, a
corporate proxy and an image cache all fetch it, and they do it at the same moment.

🔴 **S3, which asserts the outcome under eight concurrent requests, does not catch a
check-then-insert.** That was measured, not assumed: replacing the insert-and-catch with a prior read
left S3 green on three consecutive runs. Eight requests injected through one Node event loop do not
lose the race; separate connections from separate proxies do.

So S3a asserts the **mechanism**, from an outside witness the wrong implementation cannot satisfy —
the unique index over `(delivery_id, kind, link_ref)`, read out of `pg_indexes`. Dropping that index
in the live database turns S3a red while the schema file still declares it, which is the proof that
the witness reads the database rather than the declaration.

Both are kept. S3 catches deduplication disappearing entirely; S3a catches it being moved into
application code where the race can be lost.

## A small inaccuracy, recorded rather than filed

The controller's comment describes the inlined pixel as 43 bytes. The constant decodes to 42. It is
harmless — `content-length` is computed from the buffer, so the header and the body agree — but a
test that repeated the comment's number would have been asserting the comment. S1 asserts the GIF
magic bytes and that the declared length is the payload's own.

| #   | Given / When                                             | Then                                                                                          | Class     |
| --- | -------------------------------------------------------- | --------------------------------------------------------------------------------------------- | --------- |
| S1  | a valid token                                            | 200 `image/gif`, uncacheable, `content-length` equal to the payload's own length              | happy     |
| S2a | 🔴 two requests with the same valid token                | only the clock and the rate-limit counter differ — the bound S2 uses is measured, not assumed | happy     |
| S2  | 🔴 a wrong signature, an unknown delivery, junk, and `.` | same status, same bytes, and header differences within S2a's bound — AC 1                     | happy     |
| S3  | 🔴 eight concurrent fetches and one more                 | exactly one recorded open — AC 4                                                              | happy     |
| S3a | 🔴 the once-per-delivery rule itself                     | a unique index over `(delivery_id, kind, link_ref)` in the database — AC 4                    | happy     |
| S4  | a recorded open                                          | names the delivery; carries neither the address nor the person's id                           | pii       |
| S5  | 🔴 a forged token                                        | records nothing                                                                               | happy     |
| S6  | no credentials, then a garbage cookie                    | 200 both times, identical bytes — a mail client carries no session                            | unauth    |
| S7  | 🔴 any response                                          | never JSON; the derived tier is `public-unauthenticated` — AC 7                               | ratelimit |
| S15 | 🔴 an open and a click, then the person is erased        | classified `personal`/`full`/`delete`, and the rows are gone — AC 6                           | pii       |

**Not applicable:** `validation` (the only input is a token, and a malformed one must be answered
identically to a valid one — refusing it with a 400 would be the oracle this endpoint exists to
avoid), `round-trip` (the write is asserted by S3 and S3a; there is no readable resource), `forbidden`
and `unauth` in the usual sense (the endpoint is public by necessity — S6 asserts credentials change
nothing), `notfound` (a 404 would be an oracle), `conflict`, `ownership`, `feature-gate`, `locale`
(a GIF has no locale), `list`.
