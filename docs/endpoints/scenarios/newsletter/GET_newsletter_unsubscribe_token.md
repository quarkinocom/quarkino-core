---
id: GET /newsletter/unsubscribe/{token}
auth: public
feature: "—"
test: test/endpoint/newsletter/newsletter.test.ts
dependsOn:
  - POST /newsletter/subscribe
settings: []
i18n: n/a — the outcome is a query parameter on a storefront redirect
notes: "🔴 Deliberately NOT single-use: the token survives so an old email's footer link keeps working. Gated on no feature (F-443): it works with the newsletter switched off."
perf:
  notBenchable: "a signed link from one mail: the first request unsubscribes and every other one is the no-op redirect, so a load test measures the repeat"
---

# GET /newsletter/unsubscribe/{token} — scenarios

- **Auth:** public — the token is the credential
- **Test:** `test/endpoint/newsletter/newsletter.test.ts`

## The opposite decision from confirm, and it is the right one

The confirmation token is spent on use. The unsubscribe token is **kept**, so a re-click is
idempotent and every link in every email ever sent keeps working. That asymmetry is the interesting
thing about this endpoint, and the scenarios pin both halves of it: the row after an unsubscribe
still carries its token, and a second click answers `unsubscribed` again rather than `invalid`.

Getting this backwards would be a GDPR failure of the most ordinary kind — a person clicks
unsubscribe in an old newsletter, is told the link is invalid, and reasonably concludes they are
still subscribed. One-click opt-out means the click works whenever it happens.

## What it reaches beyond its own row

An unsubscribe on a row linked to an account also clears that account's marketing consent, so the two
records cannot disagree. The scenario asserts both, because a subscriber row set to UNSUBSCRIBED
beside an account still flagged as consenting is exactly the state an audit would find and nobody
would be able to explain.

The write is guarded by `if (subscriber.consentStatus !== "UNSUBSCRIBED")`, so a second click writes
nothing at all — `unsubscribedAt` records when they **first** withdrew, which is the date that
matters, not the last time they clicked a stale link.

## Scenarios

| #   | Given / When                                            | Then                                                                                                      | Class      |
| --- | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | A subscribed address's unsubscribe link                 | 302 to `…/newsletter/unsubscribed?status=unsubscribed`; the row is UNSUBSCRIBED with `unsubscribedAt` set | happy      |
| S2  | 🔴 A **different input**: an address tied to an account | the same, **and** the account's marketing consent is cleared — the two records cannot disagree            | round-trip |
| S3  | 🔴 The same link clicked again                          | `status=unsubscribed` again, the token still on the row, and `unsubscribedAt` **unchanged**               | conflict   |
| S4  | A token nobody issued                                   | `status=invalid`, and nothing changes                                                                     | notfound   |
| S5  | 🔴 A PENDING subscriber's unsubscribe link              | UNSUBSCRIBED — you may opt out of something you never confirmed                                           | happy      |
| S6  | An empty token, and one with URL-unsafe characters      | a redirect with `status=invalid`, never a 500                                                             | validation |

**Not applicable:** `unauth`/`forbidden` — the token is the authorisation. `list`, `pii`,
`feature-gate`, `locale`. `ratelimit` — a limiter on the opt-out path is a way to keep somebody
subscribed, which is the one outcome this endpoint must never produce.
