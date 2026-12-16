---
id: POST /admin/claims/{id}/inspect
auth: admin
feature: "—"
test: test/endpoint/admin/claims.test.ts
dependsOn:
  - GET /admin/claims/{id}
  - POST /admin/claims/{id}/transition
settings: []
i18n: n/a
notes: "Reachable only from a state a transition opens — and no transition is reachable as shipped (#1028)."
---

# POST /admin/claims/{id}/inspect — scenarios

- **Auth:** admin · **Permission:** `claims.process`
- **Test:** `test/endpoint/admin/claims.test.ts`

## 🔴 This endpoint cannot be reached at all on a shipped instance

Inspecting requires `state.decisionsOpen`, which is true of `received` and `inspected` and of no state a
claim can be in without a transition. **#1028**: every seeded transition is refused for every admin, so
a claim never leaves `raised` and this endpoint answers

```
409 {"error":{"code":"CONFLICT","message":"This return is raised, so its items can no longer be decided."}}
```

to every request ever made to it. S5 pins that refusal as the behaviour it actually is — a claim in the
wrong state — rather than as the defect, because the defect is one route away and belongs on its own
document.

Every other scenario here rewrites the seeded workflow rows to hold a **capability** in
`requiredCapability` before it walks the claim into `received`. That is the workaround and it is also
the proof of #1028's diagnosis: with a capability in that column the same requests work, so the column's
contents are the whole defect and the mechanism around them is sound.

## 🔴 The inspector's finding never overwrites the customer's words

The whole reason `inspectedReason` is its own column. S2 writes a finding onto an item whose
`claimedReason` is already set and asserts **both** afterwards, by value. The precedent collapsed the
two into one field, which is why an inspection could quietly rewrite what a customer had said about
their own return.

## `null` does not clear a finding; the empty string does

A patch, not a replacement: `input.inspectedReason?.trim() ?? item.inspectedReason` keeps the old value
for `null` and for an omitted key alike, because `null?.trim()` is `undefined`. The empty string is not
nullish, so `""` survives the `??` and clears the field.

The body schema declares `inspectedReason: ["string", "null"]`, which makes `null` look like the
clearing value. It is not. S3 pins all three — omitted, `null`, `""` — as they behave, because an
integrator reading only the schema would guess wrongly and the guess is silent.

## AC7: the history row is written inside the transaction that made the change

`captureChange(tx, …)` takes the caller's transaction client, so a rolled-back inspection leaves no
history claiming it happened. A history containing changes that did not occur is worse than one missing
an entry: nothing in the data can falsify it. S4 asserts the row exists, names the **operator** (from
the request context, not from an argument — nothing in this path passes an actor id), names the item,
and carries the fields that moved with their old and new values.

## Not applicable

- `feature-gate`, `ratelimit`, `locale` — no flag, not rate-limited, nothing translated.
- `ownership` — the organisation reach, in `test/integration/claim-organization-scope.test.ts` (#692).
- `conflict` on a duplicate — an inspection is idempotent by design; recording the same finding twice is
  two history rows and one state, which S3 already covers.

## Scenarios

| #   | Given / When                                                                    | Then                                                                                                                                          | Class      |
| --- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | A finding recorded on a received claim's item                                   | 200, and the item read back through `GET /admin/claims/{id}` carries the finding, the condition and the damage flag                           | round-trip |
| S2  | 🔴 A finding recorded on an item whose `claimedReason` is already set           | both readable afterwards, by value — the inspector's words did not land on the customer's                                                     | happy      |
| S3  | 🔴 `inspectedReason` omitted, then `null`, then `""`                            | omitted and `null` both leave the finding standing; `""` clears it — the schema's `null` is not the clearing value                            | validation |
| S4  | 🔴 An inspection by a named operator                                            | a `claim_item` change record naming that operator, that item, and `damaged`/`condition`/`inspectedReason` with their old and new values (AC7) | round-trip |
| S5  | 🔴 An inspection while the claim is still `raised`                              | 409 naming the state, and the item is unchanged — the state that is unreachable past is #1028                                                 | conflict   |
| S6  | An item id belonging to a different claim, and an id never issued               | 404 to both, identical bodies — an item is found within its claim or not at all                                                               | notfound   |
| S7  | `claimItemId` omitted; then an unknown field; then a `condition` over its bound | 400 each, `details.fields` naming the field                                                                                                   | validation |
| S8  | No cookie, then a garbage token                                                 | 401 both times, and nothing written                                                                                                           | unauth     |
| S9  | An operator holding `orders:manage` and not `claims:manage`                     | 403, and nothing written                                                                                                                      | forbidden  |
