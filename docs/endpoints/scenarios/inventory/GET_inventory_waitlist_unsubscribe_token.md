---
id: GET /inventory/waitlist/unsubscribe/{token}
auth: public
feature: "—"
test: test/endpoint/inventory/waitlist.test.ts
dependsOn:
  - POST /inventory/waitlist
settings: []
i18n: n/a
notes: "Answers 200 for a token that never existed, on purpose — a 404 would be a way to test tokens. It is an `updateMany`, which is what makes that honest."
perf:
  notBenchable: "a signed link from one mail: the first request removes the wait and every other one is the no-op, so a load test measures the repeat"
---

# GET /inventory/waitlist/unsubscribe/{token} — scenarios

- **Auth:** public · **Permission:** none · **Rate limit:** bespoke, 20/minute keyed by address
- **Test:** `test/endpoint/inventory/waitlist.test.ts`

## 🔴 A garbage token is a 200, and that is the design

`unsubscribeFromWaitlist` is a single `updateMany` with no read and no existence check:

```ts
await prisma.stockWaitlistEntry.updateMany({
  where: { unsubscribeToken: token, unsubscribedAt: null },
  data: { unsubscribedAt: new Date() },
});
```

An unknown token matches nothing, updates nothing, and the route answers 200. A 404 would be a way to
test tokens — and the tokens are 24 random bytes precisely because they are the only thing standing
between a stranger and somebody else's subscription, so an oracle that says "that one was real" is worth
more to an attacker than the unsubscribe itself.

The shape is what makes it honest. A version that read the row first and then decided would have a branch
where the answer could differ, and somebody would eventually make it differ for a good-looking reason.
There is no branch here.

## It is a GET that writes, because it is a link in an email

Unusual, and deliberate: the caller is a mail client following a one-click link, and a mail client sends
GET. That makes the endpoint reachable by a link prefetcher, which is a real cost — a scanner following
the link unsubscribes somebody who never clicked. The mitigation is that the outcome is recoverable: a
join with the same address revives the row (`POST /inventory/waitlist`, S4), so the worst case is one
missed notification rather than a lost subscription.

## Idempotent by construction

The `where` includes `unsubscribedAt: null`, so a second visit matches nothing and the first timestamp
stands. S3 asserts the timestamp does not move, which is the difference between "idempotent" and
"answers 200 twice".

## Not applicable

`unauth` and `forbidden` (public), `conflict`, `list`, `notfound` (deliberately absent — S2 is that
decision), `ownership` (the token IS the authorisation), `feature-gate`, `locale`, `pii` (the body is
`{"ok":true}`).

| #   | Given / When                                     | Then                                                                                                                     | Class              |
| --- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ | ------------------ |
| S1  | a real token from a waitlist join                | 200 `{ ok: true }`; the row carries `unsubscribedAt`                                                                     | happy · round-trip |
| S2  | a token that never existed                       | 200 — identical body, and no row anywhere was touched                                                                    | security           |
| S3  | the same real token twice                        | 200 both times, and the first timestamp is unchanged                                                                     | edge · round-trip  |
| S4  | a token belonging to somebody else's entry       | 200 and only THAT entry is unsubscribed — the token names one row, not an address                                        | round-trip         |
| S5  | an unsubscribed address rejoining                | the row is revived — one missed notification, not a lost subscription                                                    | round-trip         |
| S5b | 🔴 the link as the back-in-stock mail renders it | an absolute address of this route, which unsubscribes when followed; and a rejoin is mailed again (**F-219**, **F-218**) | round-trip         |
| S6  | a token of 129 characters                        | 400 `REQUEST_VALIDATION` in the envelope — the declared 128 is the real bound (#1035 · #876)                             | validation         |
| S7  | 21 requests from one address inside a minute     | the 21st is 429 `RATE_LIMITED` in the standard envelope                                                                  | ratelimit          |

## 🔴 S2 is unfalsifiable by looking at the response, so it looks at the table

The whole assertion is that a garbage token and a real one are indistinguishable to the caller. Both give
`{"ok":true}`, so comparing bodies proves nothing beyond "neither threw". What S2 adds is the other side:
after the garbage token, `updateMany` touched zero rows and every existing entry still has
`unsubscribedAt: null`. Without that half the test would pass just as well against an implementation that
unsubscribed everybody on an unknown token.
