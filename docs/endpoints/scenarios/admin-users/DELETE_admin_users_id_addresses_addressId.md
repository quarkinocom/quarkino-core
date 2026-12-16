---
id: DELETE /admin/users/{id}/addresses/{addressId}
auth: admin
feature: "—"
test: test/endpoint/admin/admin-users-privileged.test.ts
dependsOn:
  - GET /admin/users/{id}/addresses
settings: []
i18n: n/a
notes: "Deleting the default re-promotes a survivor — an account with addresses and no default is the state every checkout has to special-case."
perf:
  notBenchable: "the row is gone after the first request, so every other one takes the 404 path — the harness's 99%-2xx floor refuses the record"
---

# DELETE /admin/users/{id}/addresses/{addressId} — removing one

- **Tier:** 4 · **Auth:** admin (`users.destroy` ← `users:manage`)
- **Test:** `test/endpoint/admin/admin-users-privileged.test.ts`

## The delete repairs the invariant rather than leaving it broken

An account holding addresses and no default is the state every checkout, every shipping quote and
every panel screen has to special-case. So removing the default **promotes a survivor**, and S1
asserts the promotion rather than only the absence.

Deleting the **only** address is the one case where no default is correct, because there is nothing
left to be one. S2 covers it, so the promotion cannot be implemented as "always promote something".

## 🔴 404 for somebody else's address, and it survives

The status code alone cannot tell a refusal from a delete-then-complain. The ownership check has to
run **before** the delete, and the victim's row is the only thing that proves it did — which is why S3
asserts both.

Sabotage-verified by unscoping `findAddressForUser` from its `userId`: the scenario goes red, and it
goes red on the surviving row rather than on the status.

404 rather than 403, on the same reasoning as the sessions endpoint next door: an id that answered
differently depending on whose it was would be an existence oracle over other people's records.

| #   | Given / When                                     | Then                                                                        | Class              |
| --- | ------------------------------------------------ | --------------------------------------------------------------------------- | ------------------ |
| S1  | the default, with another address present        | 204; the row is gone and the survivor becomes the default                   | happy + round-trip |
| S2  | the only address                                 | 204; the account is left with none, and nothing is promoted                 | round-trip         |
| S3  | 🔴 an address belonging to somebody else         | 404, and **their** row still exists, still theirs                           | ownership          |
| S4  | an address id that never existed                 | 404                                                                         | notfound           |
| S5  | the audit row left behind                        | one `user.address_delete`, naming the operator, the account and the address | round-trip         |
| S6  | an admin without `users:manage`, then no session | 403 then 401, and the address survives both                                 | unauth + forbidden |

**Not applicable:** `validation` (both inputs are path parameters), `conflict`, `list`, `locale`,
`feature-gate`, `ratelimit`, `pii` (there is no body).
