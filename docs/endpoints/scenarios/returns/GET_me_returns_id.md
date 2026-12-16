---
id: GET /me/returns/{id}
auth: user
feature: "—"
test: test/endpoint/returns/claims.test.ts
dependsOn:
  - POST /me/orders/{id}/claims
  - POST /auth/otp/verify
settings: []
i18n: n/a
notes: "Carries the line value frozen at raise time, so an edit to the order afterwards cannot move what the claim is worth."
---

# GET /me/returns/{id} — scenarios

- **Auth:** user · **Permission:** none beyond owning the claim
- **Test:** `test/endpoint/returns/claims.test.ts`

## What the customer is shown, and what was frozen when they raised it

Two figures on this response are snapshots rather than live reads, and both exist for the same
reason: a return is a claim about a moment, and the moment must not move.

- **`deadlineAt`** is computed from the delivery event at raise time and written onto the claim. An
  owner shortening the reason's window afterwards cannot make an accepted claim late. Asserted on the
  raise document, where the freezing happens, and read back through this route.
- **`items[].lineGrossMinor`** is taken from the order line at raise time. An edit to the order
  afterwards cannot move what this claim is worth.

## 🔴 Somebody else's claim is compared, not merely refused

Same reasoning as the order route: a 403 confirms the claim exists. S2 compares the body against an
id that never existed rather than asserting `404` twice, because the failure this guards against is a
later refusal that is _more helpful_ on one of the two.

## Scenarios

| #   | Given / When                                              | Then                                                                                                                               | Class      |
| --- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | A customer reads a claim they raised                      | 200 with the claim's id, order, reason and `raised` state, one item, the frozen line value, and `Cache-Control: private, no-store` | happy      |
| S2  | 🔴 Another customer's claim, and an id that never existed | 404 for both, byte-identical                                                                                                       | ownership  |
| S3  | An id of 41 characters                                    | 400 `REQUEST_VALIDATION` — `claimIdParamsSchema` bounds it at 40                                                                   | validation |
| S4  | No session                                                | 401                                                                                                                                | unauth     |

**Not applicable.** `notfound` is folded into S2 for the reason above. `round-trip` — a read; it is
the read half of the raise and cancel round trips, and carries their frozen values. `conflict` — no
write. `forbidden` — no 403 on this surface. `feature-gate` — not behind a flag. `locale` — the
claim carries `stateNameKey` for the storefront to localise rather than a rendered message.
`list` — a single row. `pii` — the claim is the caller's own; the operator's side of it (the
inspector's findings, the rejection reason) is on the same DTO and is deliberately visible to the
customer, because a decision about their goods is theirs to read. `ratelimit` — not metered.

## Perf

`pending`. Benchmarking is serial and belongs to the coordinator.
