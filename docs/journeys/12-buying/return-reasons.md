# Return reasons

Each reason carries the rules of the returns raised under it: how long, whether pictures are asked for, whether the piece goes back on the shelf. Operators change them without a release.

## Who, and what must be true first

- `claims.list` to read. `claims.config` to change; it comes with `settings:manage`, not with `claims:manage`.
- Changes only by an operator acting for the whole instance; inside another organisation they are refused. Reasons are the instance's.
- No switch. All four routes are experimental.
- Five reasons are shipped and cannot be deleted [src/services/order/claim/default-process.ts]:

| Key                | Days | Pictures | Back on sale |
| ------------------ | ---- | -------- | ------------ |
| `withdrawal`       | 14   | no       | yes          |
| `damaged`          | 30   | yes      | no           |
| `not_as_described` | 30   | yes      | yes          |
| `authenticity`     | none | yes      | no           |
| `wrong_item`       | 30   | no       | yes          |

## The map

```mermaid
stateDiagram-v2
  [*] --> Active: "created"
  Active --> Off: "isActive false"
  Off --> Active: "isActive true"
  Active --> Deleted: "own reason, no claim names it"
  Off --> Deleted: "own reason, no claim names it"
  Off --> Off: "claims that name it are worked on"
  Deleted --> [*]
```

## Journeys

### J1. An operator adds "Too small" and lengthens the withdrawal window

**Where they are.** Returns, "Reasons".

1. `GET /admin/claims/reasons` → all, the switched-off ones too, in the customer's order.
2. "Add" → `POST /admin/claims/reasons` with `key` (`too_small`: small letters, digits, underscore, letter first), `name` (120), `deadlineDays` (0 to 3650, or null said on purpose: a reason without a window is open for ever), and, if wanted, `requiresEvidence`, `restocks`, `isActive`, `sortOrder` → 201.
3. They open "Right of withdrawal" → `PATCH /admin/claims/reasons/withdrawal` `{deadlineDays: 30}` → 200.

**Result.** The customer's list has the new one at the next read. Orders delivered 20 days ago may be withdrawn again.

**If, and else.**

| What is different               | Answer                                      | What the operator sees                                         | What next                                                              |
| ------------------------------- | ------------------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `claims:manage` only            | 403                                         | The list, and a save that fails                                | Ask for settings; the panel hides the buttons                          |
| Acting in an organisation       | 403 `claim.reasons_are_the_instances`       | —                                                              | Switch to the instance                                                 |
| A key with capitals or spaces   | 422 field `key`: `claim.reason_key_invalid` | —                                                              | —                                                                      |
| The key is taken; second press  | 409 `claim.reason_key_taken`                | —                                                              | Reload                                                                 |
| `deadlineDays` left out         | 400                                         | —                                                              | Say it                                                                 |
| `deadlineDays: 0`               | 201                                         | Nobody can use it: the window closes at the moment of delivery | —                                                                      |
| Empty change                    | 400                                         | —                                                              | —                                                                      |
| The key in a change             | 400, unknown field                          | —                                                              | Keys are for good                                                      |
| Reason gone                     | 404 `claim.reason_not_found`                | —                                                              | Reload                                                                 |
| A shipped name is changed       | 200; its `nameKey` is cleared               | The one name in every language                                 | **No way back** to the translated name through the API                 |
| Two operators at once           | Last write wins                             | —                                                              | No `If-Match`                                                          |
| `withdrawal` switched off       | 200, no warning                             | —                                                              | [Withdrawing](asking-for-a-return.md) answers 404: a legal right, gone |
| Evidence asked for `withdrawal` | 200, no warning                             | —                                                              | The one-press withdrawal can no longer be sent                         |
| Another language                | One `name`; no translation route            | —                                                              | —                                                                      |

**What else changes.** Audit `ClaimReasonCreate`, `ClaimReasonUpdate` with before and after. No message.

**Order and time.** A claim keeps the deadline it was raised under. `restocks` is read when the claim is finalised, so a change reaches open claims. A customer with the form open meets the new rules on sending.

**Can it be taken back.** Change it again; the audit row has the old values.

### J2. An operator takes a reason away

1. Own reason, never used: `DELETE /admin/claims/reasons/{key}` → 204.
2. Otherwise: `PATCH` `{isActive: false}`; the customer no longer sees it, claims under it go on.

**If, and else.** A shipped one: 409 `claim.reason_system`. A claim names it, a cancelled one included: 409 `claim.reason_in_use` (asked in the same statement, so a claim raised in the same second wins). Second press: 404 `claim.reason_not_found`. A customer with the form open: 404 `claim.reason_not_found` at sending.

**What else changes.** Audit `ClaimReasonDelete` with its rules. **Can it be taken back.** Make it again under the same key.

## Seen as a product

1. **"Delivery is refunded too" is stored and read by nothing.** checked. **Found:** `prisma/schema/commerce/claims.prisma:150` and the seeds (`src/services/order/claim/default-process.ts:273`) hold `refundsShipping`; no service reads it, and no answer or body has it (a comment for it is left in `src/models/claim/claim.schemas.ts`).
2. Switching off or hardening `withdrawal` should warn, or be refused.
3. Names need translations; a renamed shipped reason loses them for good.
4. A window in working days, from the order, or different by product kind cannot be said.
5. Two of these lists, the reasons and the workflow, belong on one screen; the workflow has no screen.

## Operations told here

| Operation                            | Journey | Scenario document                                                                                               |
| ------------------------------------ | ------- | --------------------------------------------------------------------------------------------------------------- |
| `GET /admin/claims/reasons`          | J1      | [GET_admin_claims_reasons.md](../../endpoints/scenarios/admin-claims/GET_admin_claims_reasons.md)               |
| `POST /admin/claims/reasons`         | J1      | [POST_admin_claims_reasons.md](../../endpoints/scenarios/admin-claims/POST_admin_claims_reasons.md)             |
| `PATCH /admin/claims/reasons/{key}`  | J1, J2  | [PATCH_admin_claims_reasons_key.md](../../endpoints/scenarios/admin-claims/PATCH_admin_claims_reasons_key.md)   |
| `DELETE /admin/claims/reasons/{key}` | J2      | [DELETE_admin_claims_reasons_key.md](../../endpoints/scenarios/admin-claims/DELETE_admin_claims_reasons_key.md) |
