---
id: POST /admin/users/
auth: admin
feature: "—"
test: test/endpoint/admin/admin-users.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "🔴 AC 4 is a DIVERGENCE guard: an operator-created account is provisioned exactly like a self-registered one, asserted as a comparison."
perf:
  notBenchable: "the email is unique, so every request after the first is a 409 — a bench would measure the conflict path and the harness's 99%-2xx floor refuses the record"
---

# POST /admin/users/ — scenarios

- **Tier:** 4 · **Auth:** admin (`users.create` ← `users:manage`)
- **Test:** `test/endpoint/admin/admin-users.test.ts`

## This endpoint had no test at all

Nine of this bundle's ten endpoints were reached by something. This one was reached by nothing —
`test/integration/admin-users.test.ts` covers the list, the edit, the deactivate, the addresses and
the delete, and never creates a user through the API. Six scenarios here are its first coverage.

## 🔴 The parity criterion, and why it is written as a comparison (AC 4)

The criterion says a created account must be provisioned with what registration provisions, "so the
two paths cannot diverge". That is a **divergence guard**, so the assertion is not "the created
account has a wallet" — it is that the two paths **agree, whatever they agree on**:

```ts
expect(byOperator).toEqual(bySelf);
expect(byOperator.length).toBeGreaterThan(0);
```

The second line is the non-vacuity half and it is not decoration. Without it, `[] === []` passes while
proving that neither path provisions anything, which is precisely the failure the criterion is about.

Both sides are driven **over HTTP** — the admin endpoint, and a real OTP registration. Reaching for
`provisionWalletsForUser` directly would prove that one function does the same thing twice, which is
not the claim.

Two things must both be true for the test to mean anything, and they fail differently. Without the
`wallet` feature flag the provisioner returns immediately; without a default currency `ensureWallet`
throws into a `catch` that only logs. A parity test written without the currency passes by finding
nothing on either side — which is the vacuity the non-vacuity assertion exists to catch.

## An unknown field is refused, not dropped

`createUserBodySchema` is `additionalProperties: false`, so an operator who sends `role: "ADMIN"` gets
a 400 naming `role` rather than a CUSTOMER account they believe is an admin. Promotion has its own
endpoint (`PATCH /admin/users/{id}/role`, T30.57) because it requires a password when the target is an
admin, and a create that quietly ignored the field would be the worst of the three possible designs.

`emailVerified` defaults to false: the operator asserting they know the address is real is a different
act from the address having been proven, and S2 asserts both branches.

| #   | Given / When                                        | Then                                                                      | Class              |
| --- | --------------------------------------------------- | ------------------------------------------------------------------------- | ------------------ |
| S1  | a well-formed body                                  | 201; persisted, and reads back through `GET /admin/users/{id}`            | happy + round-trip |
| S2  | with and without `emailVerified: true`              | `emailVerifiedAt` is null then set — the operator vouching is its own act | happy              |
| S3  | `role: "ADMIN"`, then a phone that is not E.164     | 400 naming `role`, then 400 naming `phone`; no admin is created           | validation         |
| S4  | an email that already belongs to somebody           | 409; the first account keeps its name                                     | conflict           |
| S5  | 🔴 created by an operator vs registered through OTP | the two wallet sets are **equal**, and non-empty (AC 4)                   | round-trip         |
| S6  | an admin without `users:manage`, then no session    | 403 then 401, and nothing is written                                      | unauth + forbidden |

**Not applicable:** `notfound` (no path parameter), `ownership`, `list`, `locale`, `feature-gate`
(the wallet flag is a fixture here, not the subject), `ratelimit`, `pii` (covered on the read).
