---
id: POST /me/push-devices
auth: user
feature: "—"
test: test/endpoint/account/push-devices.test.ts
dependsOn:
  - POST /auth/otp/verify
settings:
  - "rate limit: 20 / hour"
i18n: n/a
notes: "🔴 A subscription already owned by another account is REFUSED (403), never reassigned."
perf:
  notBenchable: "rate-limited to 20/hour by design — a load test would measure the limiter"
---

# POST /me/push-devices — scenarios

- **Tier:** 2 · **Auth:** user
- **Rate limit:** 20 / hour, tighter than the app default
- **Test:** `test/endpoint/account/push-devices.test.ts`

## 🔴 Refused, not reassigned (issue AC 6)

The endpoint is minted **per browser** by the push service. So the same endpoint arriving under a
second account means one of two things: a shared browser, or somebody claiming another person's
device. `registerPushDevice` refuses it — `ForbiddenError`, `notification.push_subscription_not_yours`.

Silently reassigning it is the obvious implementation and it is the dangerous one: **the first
person's notifications would start arriving on the second person's screen**, with nothing anywhere
recording that it happened.

Note the deliberate asymmetry with the inbox, one document over: a foreign inbox id answers **404**
so it cannot be used to enumerate; a foreign push endpoint answers **403**. The difference is who
already knows the value. An inbox id is opaque and would have to be guessed; a push endpoint is a
string the caller's own browser handed them, so a 403 tells them nothing they did not already have.

## 🔴 Why it is rate-limited at all (issue AC 7)

Registration writes a row per **distinct endpoint**, and the endpoint is a string the client
supplies. Without a ceiling, a loop is an unbounded table — which is why the route sets
`{ max: 20, timeWindow: "1 hour" }` rather than inheriting the app default. Twenty is far above any
real browser's needs and far below a useful write loop.

## What the customer lens claimed about `label`, and what the code answered

The lens argued that a label is cosmetic, so refusing a whole registration over one would cost a
person their notifications for a naming choice — and `registerPushDevice` appears to agree: it
writes `label: input.label?.slice(0, 120) ?? null`.

**It does not truncate.** `registerPushDeviceBodySchema` bounds `label` at `maxLength: 120`, the
same number, so AJV answers 400 before the service runs. The controller is the function's only
caller, which makes the `slice` unreachable in production — defensive code for a path that does not
exist. The scenario was written the lens's way first and failed, which is how the disagreement was
found.

Left as it is, deliberately. Removing the slice would leave the service unguarded if a non-HTTP
caller is ever added; widening the schema to let it run would change a documented contract on the
strength of a claim nobody has asked for. What is recorded here is that **120 is enforced in one
place and defended in two**, so a future change to the bound must move the schema, not the service.

## A registration belongs to the session that made it — F-064

A push registration records the session that made it: the access token's `sid`, which is carried to the
new refresh-token row at every refresh, so it survives a token rotation. Signing out
(`POST /auth/logout`) removes that session's registrations, and signing out everywhere
(`POST /auth/logout-all`) removes all of the person's. A device whose session has ended any other way
(revoked or expired) is sent nothing, and its browser is free: another account may now register it, where
before the answer was 403. A registration made before this release names no session and behaves as
before. Migration `20261217110000_push_subscriptions_session`. Tests in
`test/integration/push-session.test.ts`. S4 still holds for a browser whose session is live.

## Idempotent per endpoint

Re-registering the same browser **updates** its row rather than adding one — a browser that
re-subscribes after a service-worker update must not accumulate rows. The keys are re-encrypted on
each write, so a rotated subscription is honoured.

| #   | Given / When                                                                                 | Then                                                                                              | Class              |
| --- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | a well-formed subscription with a label                                                      | 201 `{ id }`; the row exists and the list shows it                                                | happy + round-trip |
| S2  | 🔴 the stored keys, read straight from the database                                          | **neither key is stored in plaintext** — both are secret-boxed                                    | pii                |
| S3  | the same endpoint again, with new keys and a new label                                       | 201; still **one** row for that endpoint, with the new label — idempotent, not additive           | conflict           |
| S4  | 🔴 an endpoint already registered to user B, **live session**, sent by user A                | 403 `notification.push_subscription_not_yours`; the row still belongs to B                        | ownership          |
| S4b | 🔴 the first account signs out, then a second account registers the same browser (**F-064**) | 201; the row now belongs to the second account — the earlier session is gone                      | ownership          |
| S5  | a body with no `keys`, then an `endpoint` that is not a URI                                  | 400 both times, and no row is written                                                             | validation         |
| S6  | a label of exactly 120, then one of 121                                                      | 201 then **400** naming `label` — the bound is the schema's, not the service's                    | validation         |
| S8  | 🔴 the ceiling the route actually applies                                                    | `x-ratelimit-limit: 20` on a successful registration — the bespoke number, not the deployment one | ratelimit          |
| S7  | no cookie, then a garbage token                                                              | 401 both times, and no row is written                                                             | unauth             |
| S10 | a phone app's registration `token`, with a label                                             | 201; the row is of transport `fcm` with no keys; the list names the transport, never the token    | happy + round-trip |
| S11 | the same token again, then a browser for the same account                                    | one row for the token with the new label, and the browser as its own device                       | conflict           |
| S12 | 🔴 a token already registered to user A, sent by user B                                      | 403; the row still belongs to A                                                                   | ownership          |
| S13 | a token beside `endpoint`/`keys`; a short one; one with a space; neither form                | 400 each time, and no row is written                                                              | validation         |

**Not applicable:** `forbidden` in the capability sense (the session is the authorisation; S4 is the
ownership refusal), `notfound`, `list`, `locale`, `feature-gate`.

`ratelimit` **is** exercised, but through the header rather than by exhausting the budget. Sending 21
requests would prove the same thing and then leave every later scenario in the file sharing a spent
allowance — the limiter's state is not reset between tests the way the database is. Since
`x-ratelimit-limit` is the **per-route** number, a 20 on the response is also proof that the route's
own `config.rateLimit` is what applies rather than the deployment ceiling the suite raises.
