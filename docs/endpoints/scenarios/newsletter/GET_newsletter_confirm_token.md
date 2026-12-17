---
id: GET /newsletter/confirm/{token}
auth: public
feature: "—"
test: test/endpoint/newsletter/newsletter.test.ts
dependsOn:
  - POST /newsletter/subscribe
settings: []
i18n: n/a — the outcome is a query parameter on a storefront redirect
notes: "Every outcome is a 302. There is no error envelope here, because the caller is a mail client following a link."
perf:
  notBenchable: "a signed link from one mail: the first request confirms the subscription and every other one is the already-confirmed redirect, so a load test measures the repeat"
---

# GET /newsletter/confirm/{token} — scenarios

- **Auth:** public — the token is the credential
- **Test:** `test/endpoint/newsletter/newsletter.test.ts`

## Every answer is a redirect, including the failures

The caller is a browser opening a link from an email, so `confirm()` returns an outcome instead of
throwing and the controller redirects to `{storefront}/newsletter/confirmed?status=…` with
`subscribed`, `invalid` or `expired`. Nothing here answers the error envelope, and a scenario that
asserted a 404 for a bad token would be asserting a contract this endpoint deliberately does not
have. Each scenario therefore checks the **status parameter of the Location header**, which is the
only observable difference between the three outcomes.

## AC 3 — single-use is a property of the ROW, not of the answer

`markNewsletterSubscriberConfirmed` writes `confirmationToken: null` alongside the status, so the
lookup that found the subscriber cannot find them again and a replay resolves to `invalid`. The
scenarios assert the cleared column as well as the redirect: an implementation that kept the token
and merely refused a second confirm would answer identically today and fail the day somebody adds a
"resend" path.

The sharp sequence the criterion names is **subscribe → confirm → unsubscribe → replay the confirm
link**. A replayed link must not undo the unsubscribe, and here it cannot, because the token it
carries no longer matches any row. That is worth an explicit scenario rather than an inference: the
same guarantee could be lost by a change nobody would connect to unsubscription.

Expiry is the other half. `NEWSLETTER_CONFIRM_TTL_HOURS` bounds the window, and the expired outcome
is distinct from the invalid one — a person who waited too long is told to subscribe again, not that
their link was never real.

## Confirming reaches the account, and clears an old objection — F-086, F-060

Unsubscribing has always cleared the account's marketing consent; confirming left it false, so the two
records said opposite things. Confirming now links the subscriber row to the account that holds the
address (unless another row already holds that account) and sets that account's marketing consent to
true. An address with no account touches no account. A confirmation that follows a stranger's request for
an address that had opted out (F-060) also clears `unsubscribedAt`: the owner's own click is the fresh
opt-in that retires the old objection. Tests S1b and S1c in `test/endpoint/newsletter/newsletter.test.ts`;
the clearing of `unsubscribedAt` is asserted at the end of S6 in the same file, under `POST /newsletter/subscribe`.

## Scenarios

| #   | Given / When                                                           | Then                                                                                                                         | Class      |
| --- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | A fresh confirmation link                                              | 302 to `…/newsletter/confirmed?status=subscribed`; the row is SUBSCRIBED with `confirmedAt` set                              | happy      |
| S1b | 🔴 An account holds the confirmed address (**F-086**)                  | 302 `status=subscribed`; the row's `userId` is that account and its `marketingConsent` is now true, with its update time set | round-trip |
| S1c | An address with no account is confirmed                                | 302 `status=subscribed`; the row has no `userId` and no account's consent moves                                              | round-trip |
| S2  | 🔴 The row after S1                                                    | `confirmationToken` and its expiry are **null** — the link is spent, not merely used                                         | round-trip |
| S3  | A **different input**: the same link opened twice                      | the second is `status=invalid`, and the row is untouched                                                                     | conflict   |
| S4  | A token nobody issued                                                  | `status=invalid`, and no row anywhere changes                                                                                | notfound   |
| S5  | 🔴 Subscribe, confirm, unsubscribe, then replay the confirm link (AC3) | `status=invalid`, and the row stays UNSUBSCRIBED — a replay cannot resubscribe                                               | round-trip |
| S6  | A token whose expiry has passed                                        | `status=expired`, distinct from invalid, and the row stays PENDING                                                           | conflict   |
| S7  | An empty token, and one with URL-unsafe characters                     | a redirect with `status=invalid`, never a 500 and never a stack trace                                                        | validation |

**Not applicable:** `unauth`/`forbidden` — the token is the whole authorisation. `list`, `pii` (the
response is a redirect with a status word), `feature-gate`, `ratelimit` — an unguessable token is the
brake, and a limiter keyed on the address would lock out a shared mail gateway. `locale` — the
storefront page owns the copy.
