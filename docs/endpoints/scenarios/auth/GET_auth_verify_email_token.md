---
id: GET /auth/verify-email/{token}
auth: public
feature: "—"
test: test/endpoint/account/email-change.test.ts
dependsOn:
  - POST /me/profile/email
settings: [storefront_url]
i18n: n/a
notes: "🔴 Every outcome is a 302 to a branded page — the result is a query parameter, not a status code."
perf:
  notBenchable: "redeems a single-use link from one mail: the first request verifies the address and every other one takes the spent-token path, so a load test measures the refusal"
---

# GET /auth/verify-email/{token} — scenarios

- **Auth:** public
- **Depends on:** `POST /me/profile/email`
- **Test:** `test/endpoint/account/email-change.test.ts`

## 🔴 The outcome is a query parameter, so a mistake here looks like a working link

Nothing about this endpoint answers in the error envelope. Five outcomes —
`verified`, `changed`, `unavailable`, `invalid`, `expired` — all leave as
`302` to a page that says so, because the caller is a mail client's browser and a JSON error page in
front of a person is not an answer.

## The account decides where it lands (#214)

An operator's link lands on the panel, `{ADMIN_APP_URL}/account?emailStatus=…`; anybody
else's on `{storefront}/email-verified?status=…`, the storefront of the one organisation they belong
to, or the instance's for a person in none or in several. A token nobody holds names no account and
lands on the instance's storefront. Without `ADMIN_APP_URL` nothing says where the panel is, and an
operator lands where a customer does. The request names no destination and none is read from it.

That moves where the failures live. A wrong outcome is not a 500 anybody will notice; it is a
working redirect to the wrong page. So the scenarios assert the **status parameter and the row**
together: an expired link must say `expired` _and_ leave `emailVerifiedAt` null, and a live link
must say `verified` _and_ clear the token columns. Asserting either half alone passes for a
handler that redirects correctly and writes nothing, or writes correctly and redirects anywhere.

## One URL, two kinds of link

`verifyEmailToken` tries `confirmEmailChange` first and falls through to the plain
address-verification path, because nothing in the URL says which kind of link it is and an account
can have one of each open at once. The change half is covered by the criterion-shaped blocks in the
same file (the atomic swap, the burned replay, and the address taken in between →
`status=unavailable`); the verification half is what the endpoint-shaped block adds.

## Where the branded-page promise actually stops

A token longer than **512 characters** never reaches the handler: past `MAX_PATH_PARAM_LENGTH` the
router refuses during matching and answers `414` with a JSON body, which is the raw error page this
redirect exists to avoid. It is now at least the CONTRACT envelope rather than Fastify's own shape
(#1035, fixed by #876) — before that the ceiling was Fastify's default of **100**, leaving a real
64-character token just 36 of headroom, and the body was unparseable by a client written against the
envelope. S6 pins both numbers so that shortening that margin is a decision somebody makes rather
than one they discover.

| #   | Given / When                                                             | Then                                                                              | Class      |
| --- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------- | ---------- |
| S1  | a live verification link, followed once, then again                      | `status=verified`, `emailVerifiedAt` set, token columns cleared; replay `invalid` | round-trip |
| S2  | 🔴 a link whose expiry has passed                                        | `status=expired` **and** the address is still unverified                          | happy      |
| S3  | a **different** input: a token nobody issued                             | `status=invalid`                                                                  | notfound   |
| S4  | 🔴 tokens of the wrong shape entirely                                    | 302 every time — no 4xx, no envelope                                              | validation |
| S5  | any outcome                                                              | no `Set-Cookie` — following a link signs nobody in                                | unauth     |
| S6  | a 320-character token, then one past the router's ceiling                | 302 to the branded page; past the ceiling, 414 in the contract envelope           | validation |
| S7  | 🔴 an operator's link: changed, verified, expired                        | the panel's page, with that status                                                | happy      |
| S8  | 🔴 a customer of one organisation; of several; of none                   | that organisation's storefront; the instance's; the instance's                    | happy      |
| S9  | 🔴 `returnTo`, `Host`, `X-Forwarded-Host`, `Referer` naming another site | ignored: the same page as without them                                            | ownership  |

S7 to S9 are in `test/endpoint/auth/email-link-landing.test.ts`.

**Not applicable:** `forbidden` and `ownership` (the token IS the authorisation; there is no caller
identity to compare), `conflict` (a taken address is an outcome, `unavailable`, not a status),
`feature-gate`, `pii` (the response is a redirect with one query parameter), `list`, `ratelimit`
(app default; the token is 384 bits, so guessing is not the threat model).

## Guest orders (F-262, F-263)

When this proves the account's address, guest orders placed with that exact address and owned by nobody become the account's, with the guest's deliveries and consent; an order that already has an owner is never moved. Held by `test/endpoint/auth/guest-orders-link.test.ts`.
