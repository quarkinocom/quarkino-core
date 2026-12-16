---
id: POST /content/{typeKey}/{slug}/depth
auth: public
feature: "—"
test: test/endpoint/public/content-read.test.ts
dependsOn:
  - GET /content/{typeKey}/{slug}
settings: []
i18n: n/a
notes: "🔴 Both figures are CLAIMS. The stored value is the maximum ever claimed, because the unload transport reorders and duplicates."
perf:
  notBenchable: "limited to 60 beacons a minute per reader by a constant (`DEPTH_BEACON_RATE_PER_MINUTE`) — a page sends one — so a load test from one client measures the limiter; each accepted beacon is one clamped upsert"
---

# POST /content/{typeKey}/{slug}/depth — scenarios

- **Auth:** optional
- **Depends on:** `GET /content/{typeKey}/{slug}`
- **Test:** `test/endpoint/public/content-read.test.ts`

## The transport is the design constraint

A read-depth beacon is sent as the page unloads, which means it is sent by a browser that is being
torn down. Duplication and reordering are not edge cases here, they are the normal behaviour of the
transport: the same beacon arrives twice, and a beacon describing five seconds arrives after one
describing thirty.

Three consequences, and all three are properties rather than handling:

- **The stored figure is the maximum ever claimed for the visit, not the latest.** A late beacon must
  not shrink what a reader actually read. S24 sends the same beacon twice and then a _smaller_ one,
  and asserts the stored value is still the larger — which is the assertion a "last write wins"
  implementation fails.
- **A beacon delivered twice leaves the same state as one delivered once.** Same scenario, first
  half: idempotence is not a nicety when the transport guarantees duplicates.
- **A beacon never creates a visit.** It reports on one; a beacon for a page nobody was recorded as
  visiting has nothing to update, and inventing a visit from an unauthenticated POST would make the
  read count writable from outside.

## Both figures are claims

They come from a client and are clamped to declared bounds. A figure outside them is **refused** with
a 400 naming the field rather than silently clamped: a scroll depth of 5000 is not a reader who read
very thoroughly, it is a client that is wrong, and quietly storing 100 would hide the bug in whatever
sent it.

## It answers nothing

204 with an empty body. There is nothing a client can do with a response to a fire-and-forget beacon,
and giving it one would invite a client to wait for it during unload — which is the moment there is
least time to wait.

| #   | Given / When                                  | Then                                                              | Class      |
| --- | --------------------------------------------- | ----------------------------------------------------------------- | ---------- |
| S23 | a beacon for a published entry                | 204 with an empty body                                            | happy      |
| S24 | 🔴 the same beacon twice, then a smaller one  | the stored figure is the maximum claimed, unchanged by the repeat | round-trip |
| S25 | a scroll depth outside the declared bounds    | 400 naming the field — refused, not silently clamped              | validation |
| S26 | a beacon for a draft, and for an unknown slug | 404 for both                                                      | notfound   |

**Not applicable:** `unauth` (auth is optional — an anonymous beacon is the common case),
`forbidden`, `conflict` (a duplicate is idempotent, asserted as S24 rather than refused),
`ownership`, `list`, `feature-gate`, `locale`, `pii` (the response has no body; what the beacon
stores is classified where the visit model is), `ratelimit` — this endpoint DOES carry a bespoke
limit keyed on the user or the IP, and it is the one place in this bundle where that is true; the
limiter's own behaviour is asserted in `_meta/rate-limit-policy`, which reads the declaration rather
than exercising the ceiling.
