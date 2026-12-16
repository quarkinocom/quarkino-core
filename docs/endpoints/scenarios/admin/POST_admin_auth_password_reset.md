---
id: POST /admin/auth/password-reset
auth: public
feature: "—"
test: test/endpoint/admin/admin-password-reset.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "Answers identically for an address with an administrator and one without — the difference is in the MAILBOX. Bespoke 5/10min ceiling by IP; a second, silent floor per ADDRESS inside the service."
---

# POST /admin/auth/password-reset — scenarios

- **Tier:** 4 · **Auth:** public · **Area:** admin · **Test:** `test/endpoint/admin/admin-password-reset.test.ts`

## The only unauthenticated write on the admin surface

Before #803 the whole admin authentication surface assumed a live session, so an administrator who
forgot their password had no path back in: another admin edited the row, or somebody opened the
database. On the single-admin white-label instance this backend exists for, there was no path at all.

## The response is a constant, and that is the security property

The endpoint is unauthenticated. A caller who could tell "that address has an administrator" from
"it does not" would have the instance's administrator directory for free — a better starting point
than any password guess. So every path returns the same status and the same body: an unknown
address, a customer's address, a disabled admin, a tombstoned one, and a second request inside the
cooldown. The service has one `return`, reached whether or not anything was done, and the controller
has no branch to add.

**What differs is the mailbox**, which is the one place only the account holder can read.

## "Same timing class" — what it means here

§9.4 of `docs/milestones/wave4-identity.md`. Not constant time, which is not achievable across a
mail send and would be a flaky assertion. The claim is narrower and testable: **neither branch does
anything whose cost is visible above ordinary request noise.** Nothing here hashes a password — the
argon2 call happens only on completion, where the caller already holds the token — and the mail is
enqueued rather than sent. S3 asserts the order of magnitude with a deliberately loose bound, which
would still catch an argon2 hash added to one branch.

## Two throttles, because they answer different attacks

| Layer   | Key     | Where            | Visible?                     |
| ------- | ------- | ---------------- | ---------------------------- |
| 5/10min | IP      | the route config | yes — `x-ratelimit-limit`    |
| 2 min   | address | the service      | **no** — same 200 either way |

The per-IP ceiling is the only honest key for an unauthenticated caller, and it is useless against
somebody rotating addresses to bury a real reset mail among twenty. The per-address floor answers
that, and it has to be silent: a "too soon" refusal would answer differently for an address with an
account than for one without, which is the oracle the endpoint exists to avoid.

## Not applicable

`unauth`/`forbidden` (it is public by design — an administrator who cannot sign in cannot
authenticate), `notfound` (an unknown address is a 200, on purpose), `list`, `ownership`,
`feature-gate`.

| #   | Given / When                                          | Then                                                                 | Class      |
| --- | ----------------------------------------------------- | -------------------------------------------------------------------- | ---------- |
| S1  | an unknown address, and a known one                   | identical status and identical body; exactly one mail                | happy      |
| S2  | a customer, a DISABLED admin, a deleted admin         | the same body as an unknown address; no mail; nothing written        | security   |
| S3  | five requests each for a known and an unknown address | the medians are the same order of magnitude                          | security   |
| S4  | a second request inside the cooldown                  | 200, same body, no second mail — and the FIRST link still works      | ratelimit  |
| S5  | a request after the cooldown has lapsed               | a new link; the old one is refused, the new one works                | round-trip |
| S6  | any request                                           | `x-ratelimit-limit: 5` — the bespoke ceiling, not the deployment one | ratelimit  |
| S7  | a known address, then an unknown one                  | one audit row for the known one; none for the unknown; no PII in it  | validation |
