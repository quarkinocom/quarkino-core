---
id: DELETE /admin/entries/{id}/prices/{priceId}
auth: admin
feature: "—"
test: test/endpoint/admin/entry-prices-specs-terms-translations.test.ts
dependsOn:
  - PUT /admin/entries/{id}/prices
settings: []
i18n: error messages only
notes: "Scoped to the entry on purpose — another entry's price id is a 404, not a cross-entry deletion. Needs content_types.destroy, where the write needs .edit."
---

# DELETE /admin/entries/{id}/prices/{priceId} — scenarios

- **Auth:** admin · **Permission:** `content_types.destroy`
- **Depends on:** `PUT /admin/entries/{id}/prices`
- **Test:** `test/endpoint/admin/entry-prices-specs-terms-translations.test.ts`

## The scoping in this handler is the security property

`deleteEntryPriceForAdmin` looks the price up by its own id and then checks it belongs to the entry
in the path:

```ts
const row = await findEntryPriceById(priceId);
// Scoped to the entry, so a price belonging to another entry is a 404 rather
// than a cross-entry deletion.
if (!row || row.entryId !== entryId) throw new NotFoundError({ messageKey: "price.not_found" });
```

Without that second clause the entry id in the path would be decoration and any price in the
instance could be deleted through any entry. It is a one-line guard, so the scenario that proves it
uses **two real entries** and asserts the other entry's row is still there afterwards — an assertion
on the 404 alone would pass against a handler that deleted the row and then failed to find it.

## Deleting is not undoing an override, it is restoring a fallback

The base price takes over again, so the scenario reads the public catalog after the delete rather
than only asserting the row is gone. What an operator means by "remove this price" is "go back to
the base one", and only the catalog read can say whether that happened.

## Not applicable

- **validation** — the path carries two ids and no body; a malformed id is the 404 case.
- **conflict**, **feature-gate**, **ratelimit**, **locale**, **pii** — as for the sibling writes.

## Scenarios

| #   | Given / When                             | Then                                                                    | Class                    |
| --- | ---------------------------------------- | ----------------------------------------------------------------------- | ------------------------ |
| S1  | An authored USD price is deleted         | 204, no body; the row is gone; the catalog falls back to the base price | `happy` · `round-trip`   |
| S2  | The same id deleted a second time        | 404 `price.not_found` — the first delete is the one that succeeded      | `notfound`               |
| S3  | Entry A's path with entry B's price id   | 404, **and B's row still exists**                                       | `notfound` · `ownership` |
| S4  | A price id that names nothing            | 404 in the standard envelope                                            | `notfound`               |
| S5  | No cookie, then a garbage token          | 401 both; the row survives                                              | `unauth`                 |
| S6  | An admin holding `media:manage` only     | 403; the row survives                                                   | `forbidden`              |
| S7  | An unknown entry id with a real price id | 404, and the price survives                                             | `notfound`               |
