---
id: GET /auth/config
auth: public
feature: "—"
test: test/endpoint/auth/auth-config.test.ts
dependsOn: []
settings:
  - auth_password_min_length
  - auth_google_client_id
  - auth_registration_open
  - captcha_provider
i18n: n/a
notes: "Pre-authentication surface. AC 1 was already covered when this bundle started."
perf:
  notBenchable: "limited to 60 a minute per client by a route limit of its own, which `RATE_LIMIT_MAX` does not raise by design, so a load test from one client measures the limiter"
---

# GET /auth/config — scenarios

- **Tier:** 2 (authenticated account — but read BEFORE anybody has authenticated)
- **Auth:** public, by nature
- **Depends on:** nothing. It is what a sign-in screen reads to render itself.
- **Rate limit:** 60 / minute — a pre-authentication endpoint is a fingerprinting surface, bounded
  well above any legitimate login screen's needs.
- **Test:** `test/endpoint/auth/auth-config.test.ts`

## 🔴 Already covered when this bundle started

T30.8 AC 1 asks that this endpoint carry no secret and that the password rule it publishes be the one
the server enforces. `test/endpoint/auth/auth-config.test.ts` already asserted both, including the
sharp half — _"refuses a password one character short of what it publishes"_.

**That contradicts the bundle issue's own "Current state" line**, which says none of the eight
endpoints has a scenario document or an endpoint test. It is a generated line and it was wrong here.
Recorded so the next bundle checks its existing coverage instead of trusting it.

## What the endpoint is, and the trap in it

It **describes; it does not enforce.** The settings it reports are the ones other endpoints act on, so
the risk is not that this lies but that it and the enforcer drift apart — which is why the published
minimum is asserted by actually submitting a password one character short and watching the server
refuse it, rather than by comparing two constants.

The CAPTCHA secret lives in the **same settings group** as the CAPTCHA provider name. Naming the
provider is necessary; naming the secret would be catastrophic. The shape is closed and asserted
closed, not filtered key by key.

| #   | Given / When                                         | Then                                                      | Class        |
| --- | ---------------------------------------------------- | --------------------------------------------------------- | ------------ |
| S1  | a default instance                                   | 200 describing today's behaviour                          | happy 200    |
| S2  | a guest, with no session at all                      | 200 — it is pre-authentication by nature                  | happy 200    |
| S3  | an instance that turned a sign-in method off         | that method reports as off                                | feature-gate |
| S4  | an instance with no Google client id                 | Google is never claimed                                   | edge         |
| S5  | a CAPTCHA provider is configured                     | the provider is named; the secret beside it never appears | pii/leak     |
| S6  | the whole response shape                             | closed — nothing else the server holds leaks in           | pii/leak     |
| S7  | a password one character under the published minimum | refused by the server                                     | contract     |
| S8  | a password AT the published minimum                  | not refused for being short                               | contract     |
| S9  | more than 60 requests in a minute                    | 429 in the standard envelope                              | ratelimit    |

**Round-trip:** not applicable — read-only.

**Perf:** **not benchable** — rate-limited at 60/minute, so a load test measures the limiter.
Recorded with a reason rather than a number describing something else.
