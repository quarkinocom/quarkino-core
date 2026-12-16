---
id: GET /notifications/opt-out/{token}
auth: public
feature: "—"
test: test/endpoint/notifications/opt-out.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "🔒 The token is the whole of its authority: it names one account, and all it can do is switch that account's marketing off."
perf:
  notBenchable: "an idempotent write behind a signed token: every request after the first upserts the same rows, so a load test measures the repeat"
---

# GET /notifications/opt-out/{token} — scenarios

- **Auth:** public
- **Test:** `test/endpoint/notifications/opt-out.test.ts`

## Why an account, and not a subscriber

A previous customer may be sent a marketing reminder without having subscribed to anything: the soft
opt-in (Directive 2002/58/EC Art. 13(2)). The condition is that every such message lets them object,
free of charge and easily. The newsletter's unsubscribe link cannot be that way out, since it names a
subscriber row and these people have none.

So the link names the **account**, and following it switches the account's `marketing` group off on
every channel kind: the rows the preference screen writes, which the send path reads before it asks
about consent. Nothing new is stored, and the objection is visible, and reversible, where the person
manages their notifications (S1 reads it back there).

## A GET that writes

It is opened from an email, so it is a GET, as the newsletter's unsubscribe link is. What makes that
safe is that the write is idempotent (S2), reaches one account (S3), and can only take something away
that the account's owner can put back. A mail scanner that follows every link switches marketing off
for an account that was written to under the soft opt-in, which is the conservative failure.

## It answers the same to a stranger

A forged token, another account's signature, a string that is no token, and a real token for an
account that is gone all redirect with `status=invalid` and write nothing (S4, S5). The answer does
not say which it was.

| #   | Given / When                                                     | Then                                                                                                                                                             | Class      |
| --- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | a token minted for an account                                    | 302 to `/notifications/opted-out?status=opted_out`; marketing is off on every channel, no other group is touched, and the account's own preferences read it back | happy      |
| S2  | the same link a second time                                      | the same answer, the same rows                                                                                                                                   | happy      |
| S3  | 🔒 one account's link                                            | another account's preferences are untouched                                                                                                                      | ownership  |
| S4  | 🔒 a forged signature, another account's signature, and no token | 302 with `status=invalid`; nothing is written                                                                                                                    | validation |
| S5  | a real token for an account that is gone                         | 302 with `status=invalid`; nothing is written                                                                                                                    | notfound   |
| S6  | a token longer than the router's parameter limit                 | 414, before the handler; nothing is written                                                                                                                      | validation |
| S7  | any answer                                                       | tier `public-unauthenticated`; a redirect with no body and no content type                                                                                       | ratelimit  |

**Not applicable:** `round-trip` beyond S1 (which reads the write back through the account's own
preferences), `forbidden` and `unauth` (public by necessity: the reader of an email may not be signed
in), `conflict`, `feature-gate`, `locale` (a redirect has no content to translate), `list`, `pii`
(the response carries nothing of the account).
