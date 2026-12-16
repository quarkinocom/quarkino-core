---
id: DELETE /me/security/trusted-devices/{id}
auth: user
feature: "—"
test: test/endpoint/account-security/trusted-devices.test.ts
dependsOn:
  - "GET /me/security/trusted-devices"
settings: []
i18n: n/a
notes: "unlike a session revoke, a second call is a 404 — a revoked device is no longer an active one"
perf:
  notBenchable: "destroys the row it needs; each run must mint a fresh grant first"
---

# DELETE /me/security/trusted-devices/{id} — scenarios

- **Auth:** user · **Test:** `test/endpoint/account-security/trusted-devices.test.ts`

## What this endpoint is for, and the thing a status code does not describe

Forgetting one browser, so that browser is asked for a second factor again. The revocation is scoped
in the `WHERE` — `revokeTrustedDeviceForUser(id, userId)` returns a count, and zero is the 404 — so
**a stranger's id and a missing one are indistinguishable**, which is both the right refusal and the
right non-answer.

**Note the asymmetry with `DELETE /me/security/sessions/{id}`, which is deliberate and easy to read
as an inconsistency.** Revoking a session twice is 200 twice, because a revoked row is still that
user's row and the second call closes the same chain. Revoking a trusted device twice is 200 then
**404**, because the lookup filters to _active_ devices and a revoked one is no longer among them.
Both are defensible; a reader comparing the two should know the difference is in what "found" means
on each, not in how carefully they were written. S5 pins it.

Unlike a session, this revocation is immediate and complete: the cookie is only ever consulted by
`isTrustedDevice`, which reads the row. There is no #864-shaped window here.

## The lenses

- **customer** — one fewer remembered browser, and the next sign-in from it asks for the factor.
- **ux** — the person doing this usually just lost a laptop; `revoke-all` is the sibling they want.
- **security** — 🔴 S3 is the two-actor scenario, and it asserts the victim's row is **still
  unrevoked** rather than only that the status was 404.
- **operator / super-admin / ui** — nothing.

| #   | Given / When                                      | Then                                                                        | Class                      |
| --- | ------------------------------------------------- | --------------------------------------------------------------------------- | -------------------------- |
| S1  | one of two remembered browsers                    | 200; **round-trip** — the row goes and the directory returns only the other | happy 200 · **round-trip** |
| S2  | an id that does not exist                         | 404                                                                         | notfound                   |
| S3  | 🔴 a _different_ input: another account's real id | 404 — and that row is still unrevoked                                       | ownership                  |
| S4  | no credentials                                    | 401; nothing revoked                                                        | unauth                     |
| S5  | the same id twice                                 | 200 then **404** — the lookup is over _active_ devices                      | conflict (idempotency)     |
| S6  | any success body                                  | `{ message }` only; no credential material                                  | pii                        |

**Not applicable:** `forbidden` — no capability. `validation` — no body. `list`, `locale`,
`feature-gate` — no collection, no translatable content, no flag. `ratelimit` — none.
