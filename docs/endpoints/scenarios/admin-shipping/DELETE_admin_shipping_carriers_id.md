---
id: DELETE /admin/shipping/carriers/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/shipping-carriers-and-methods.test.ts
dependsOn: [POST /admin/shipping/carriers]
settings: []
i18n: error messages only
notes: "Shipments survive: the FK is SET NULL and `carrierKey` is a snapshot, so an old shipment keeps its courier name. 🔴 The loser of a concurrent delete gets 500 (#842)."
---

# DELETE /admin/shipping/carriers/{id} — uninstalling an account without erasing history

- **Tier:** 4 · **Auth:** admin (`shipping.destroy` ← `shipping:manage`)
- **Test:** `test/endpoint/admin/shipping-carriers-and-methods.test.ts`

## History is snapshotted, not referenced

`Shipment` carries both `carrierId` — a real relation with `onDelete: SetNull` — and `carrierKey`, a
plain string written at shipment time. Deleting a carrier therefore nulls the link and leaves the key,
so a year-old shipment still says which courier carried it. The `carrierKey` half is the one that
matters, because a SET NULL that took the name with it would be an invisible loss noticed only when
somebody opened an old order.

`test/integration/shipping-carriers.test.ts` already proves both halves under _AC9 — deleting a
carrier leaves its shipments intact and readable_. The controller between the route and
`deleteCarrierAdmin` is a pass-through, so S2 references that test rather than asserting the same rule
through HTTP: two tests of one rule disagree the day the rule changes.

This is the same pattern as `Order.shippingMethodTitle` next door, and the opposite of
`DELETE /admin/shipping/slots/{slotId}`, where bookings cascade away and the order's `deliverySlotId`
is left dangling. Which of the two a delete does is not guessable from the endpoint; it is worth
asserting on each.

## 🔴 The lost race is a 500 (#842)

```ts
export async function deleteCarrierAdmin(id: string): Promise<void> {
  if (!(await findCarrierById(id)))
    throw new NotFoundError({ messageKey: "shipping.carrier_not_found" });
  await deleteCarrier(id); // unguarded — a P2025 from here escapes as a 500
}
```

The existence check and the delete are two statements with no transaction between them, so when two
requests interleave the loser's `deleteCarrier` raises Prisma's P2025 and nothing catches it. The
correct answer is 404 — the row is gone, which is what the caller wanted — or 409 if the race is worth
reporting. This is one of twelve call sites of the same shape counted on #842.

S4 states the intended behaviour and is skipped. S5 is its deterministic sibling: it asserts the
repository call itself rejects with P2025, which needs no contention to reproduce and so cannot pass
on timing the way a two-request race can. A scenario that goes green because the interleaving did not
happen is worse than no scenario, and this pair is written so the proof does not depend on it.

| #   | Given / When                                                | Then                                                                                 | Class              |
| --- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| S1  | an existing carrier                                         | 204 with an empty body; the row is gone                                              | happy + round-trip |
| S2  | 🔴 a carrier with a shipment against it                     | **covered by `shipping-carriers.test.ts` AC9** — `carrierId` null, `carrierKey` kept | round-trip         |
| S3  | a fabricated id; then the same id again after a real delete | 404 `NOT_FOUND` both times — no tombstone, so the second delete is not a no-op       | notfound           |
| S4  | 🔴 the same id deleted twice concurrently                   | one 204 and one 404 — **skipped, #842** (today `[204, 500]`)                         | conflict           |
| S5  | 🔴 the repository's `deleteCarrier` on an id already gone   | rejects with Prisma `P2025` — the raw error #842 lets escape, proved without a race  | conflict           |
| S6  | any successful delete                                       | one audit row: `shipping.delete`, `targetType: "shipping"`, `resource: "carrier"`    | round-trip         |
| S7  | no cookie; an admin without `shipping:manage`; a customer   | 401, 403, 403 — and the carrier still exists after all three                         | unauth + forbidden |

**Not applicable:** `validation` (an id is the only input), `list`, `ownership`, `feature-gate`,
`locale`, `ratelimit`.
