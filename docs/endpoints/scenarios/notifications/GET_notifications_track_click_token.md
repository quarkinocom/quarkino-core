---
id: GET /notifications/track/click/{token}
auth: public
feature: "—"
test: test/endpoint/notifications/tracking.test.ts
dependsOn:
  - GET /notifications/track/open/{token}
settings:
  - notifications_tracking_base_url
i18n: n/a
notes: "🔴 A redirector with nowhere to aim it: the destination is read from the array the send wrote, and there is no caller-supplied target to refuse."
perf:
  notBenchable: "a link signed over one sent message: the first request records the click and every other one is the duplicate the unique key absorbs, so a load test measures the repeat"
---

# GET /notifications/track/click/{token} — scenarios

- **Auth:** public
- **Depends on:** `GET /notifications/track/open/{token}`
- **Test:** `test/endpoint/notifications/tracking.test.ts`

## The defence is an absence, not a validator

A redirector is a redirector, and the usual defence is a list of permitted hosts. This one does not
have that, and does not need it: the token names a **delivery** and a link **index**, and the
destination is read from the `trackedLinks` array written when the message was sent. There is no
query parameter, no fragment and no path segment that reaches the redirect.

The difference between the two designs matters when somebody adds a feature next year. "We validate
the target" survives a new parameter only if whoever adds it remembers the validator. "There is no
target to validate" survives it by construction. S11 asserts it per shape — seven of them, including
a URL-encoded path segment — and the property asserted is not "it redirects somewhere specific" but
that the supplied host appears **nowhere** in the answer. An extra path segment does not match this
route at all, and a 404 with no `location` reaches nobody perfectly well.

## The index is one spelling, and that is a security property

`Number(" 1")` is 1. So is `Number("0x1")`, `Number("1e0")` and `Number("+1")`. `/^\d+$/` still
accepts `"00"`. Each of those indexes the same array under a different token text, and a signed token
with several valid spellings survives any check keyed on its text — a replay ledger, a rate limiter,
a "have I seen this token" cache. The parser accepts `^(0|[1-9]\d*)$` and nothing else.

S12 tries seven spellings of zero and asserts each reaches the fallback, with a non-vacuity check
that plain `0` does resolve — a loop over rejected inputs proves nothing if the fixture never
resolves anything.

## An unknown token redirects rather than refusing

The same reasoning as the pixel: a 404 for a token that names nothing would answer the question the
endpoint exists not to answer. So an unknown token, a wrong signature and an index past the end of
the array all redirect to the instance's own base URL, and S10 compares that response against a
**real** token whose stored destination is the base — status, body, `location`, and header
differences bounded by the same set the pixel's S2a measured.

| #   | Given / When                                                   | Then                                                                                   | Class      |
| --- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ---------- |
| S8  | a valid token, index 0                                         | 302 to the destination stored with the message, uncacheable                            | happy      |
| S9  | index 0, index 1, and an index past the end                    | two different destinations, then the base URL — not an error                           | happy      |
| S10 | 🔴 a forged token, against a real one resolving to the base    | same status, body, `location`, and header differences within the measured bound — AC 1 | happy      |
| S11 | 🔴 a target as a query, a fragment, a path segment and encoded | the supplied host appears nowhere in the answer, in any of seven shapes — AC 2         | happy      |
| S12 | 🔴 seven spellings of zero                                     | each reaches the base URL; plain `0` still resolves — AC 3                             | validation |
| S13 | two fetches of link 0 and one of link 1                        | two recorded clicks, one per link — not per fetch                                      | happy      |
| S14 | 🔴 any response                                                | 302, no content type at all, empty body; tier `public-unauthenticated` — AC 7          | ratelimit  |
| S15 | 🔴 an open and a click, then the person is erased              | classified `personal`/`full`/`delete`, and the rows are gone — AC 6                    | pii        |

**Not applicable:** `round-trip` (the write is a tracking event, asserted by S13; there is no readable
resource), `forbidden` and `unauth` (public by necessity — a mail client carries no session),
`notfound` (a 404 would be an oracle; an unknown token redirects), `conflict`, `ownership`,
`feature-gate`, `locale` (a redirect has no content to translate), `list`, `pii` over a response body
(there is none — the pii claim is S15's, about the row the request creates).

## What is asserted elsewhere, deliberately

`test/integration/notification-tracking.test.ts` drives the **send** pipeline: it renders a message
and asserts over the bytes that the links were rewritten and the pixel appended, that a recipient
excluded from tracking gets neither (AC 5), that a recipient with no account is never tracked, and
that a preview mints no token. Those are flow invariants and they stay there.

The endpoint file seeds deliveries directly and mints tokens from them — no template, no channel, no
send. That difference is what makes the oracle scenarios possible at all: a fixture built by sending
a real message can only produce tokens for messages that exist, and half of what these two endpoints
promise is about tokens for messages that do not.
