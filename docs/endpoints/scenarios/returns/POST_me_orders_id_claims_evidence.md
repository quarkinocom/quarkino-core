---
id: POST /me/orders/{id}/claims/evidence
auth: user
feature: "—"
test: test/endpoint/returns/claims.test.ts
dependsOn:
  - GET /me/orders/{id}
  - POST /auth/otp/verify
settings: []
i18n: refusals are message keys
notes: "The door a return's evidence comes through. It did not exist until #1022, which is why the evidence requirement could only ever be satisfied with a string."
perf:
  notBenchable: "multipart upload to object storage — a bench measures the bucket, not the route"
---

# POST /me/orders/{id}/claims/evidence — scenarios

- **Auth:** user · **Permission:** none beyond owning the order
- **Test:** `test/endpoint/returns/claims.test.ts`

## Why this endpoint exists at all

Three return reasons require evidence, and `raiseClaim` enforced that by counting the ids in the
request. There was no customer-facing endpoint that accepted an upload — the only upload paths in
this system are a form FILE field, a UGC attachment and the operator's own media library — so the
requirement was satisfiable only with a string, which is what it was being satisfied with (#1022).

Adding the resolution and the ownership check without adding this would have refused every
evidence-bearing claim rather than accepting a fake one. The door and the check land together, and
that ordering constraint is the same one recorded on #1091 and #1092 for two other unguarded
references.

## What it records, and what the claim then checks

The upload is stamped `claim_evidence:<orderId>` (`assetIntent`, #910) and the asset is written with
the caller as its creator. Raising a return refuses any cited id that is not stamped for that order,
was not uploaded by that caller, or has been cited before. One fact, written once, read once.

Scoped to the ORDER rather than to the claim, because the evidence exists before the claim does: a
customer photographs the damage and then raises the return that cites it.

## 🔒 Private, and the answer says nothing that locates the file

The `claim_evidence` policy is `is_private`, so the public media proxy refuses the asset with a 404
— a damage photograph is of somebody's purchase and usually of their home. The 201 carries the id,
the type and the original name, and never a storage key or a bucket. U1 asserts all of it, including
that the stamped intent is this order's and that it is unspent until a claim cites it.

`ownedOrder`'s 404 is reused for somebody else's order, and U2 compares it byte for byte with the
answer for an order id that never existed: a 403 here would confirm the order exists, which is a
cross-customer read by another name.

## Scenarios

| #   | Given / When                                                     | Then                                                                                                 | Class      |
| --- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ---------- |
| U1  | 🔴 A PNG uploaded against the caller's own delivered order       | 201 `{ assetId, mimeType, originalName }`; the asset is private, stamped for this order, and unspent | happy      |
| U2  | 🔴 Another customer's order, then an order id that never existed | 404 for both, byte-identical, and no asset row                                                       | ownership  |
| U3  | No session                                                       | 401, and no asset row                                                                                | unauth     |
| U4  | A `text/plain` file the policy does not allow                    | 422, and nothing stored                                                                              | validation |
| U5  | A multipart body with no file part                               | 400                                                                                                  | validation |

**Not applicable:** `forbidden` — owning the order is the whole authorisation, and not owning it is
the 404 above. `conflict` — two uploads are two assets; the claim decides which ids it cites.
`list`, `locale`, `feature-gate`. `pii` is folded into U1: the answer carries no storage location.
`ratelimit` — the route carries 20 per 10 minutes, the same bound the form upload uses; the limiter
itself is proved once, on the form upload, rather than re-proved per route.
