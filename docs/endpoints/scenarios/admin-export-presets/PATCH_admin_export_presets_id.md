---
id: PATCH /admin/export-presets/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/export-presets.test.ts
dependsOn:
  - POST /admin/export-presets/
  - POST /admin/auth/login
settings: []
i18n: n/a
notes: "No `exporterKey` on the body — moving a preset between exporters is a different act from editing one."
---

# PATCH /admin/export-presets/{id} — scenarios

- **Auth:** admin · **Permission:** none beyond being an administrator; the owner is the session
- **Test:** `test/endpoint/admin/export-presets.test.ts`

## The body cannot name an exporter, and that is a decision

A preset's whole content is a claim about **one** exporter's columns. Accepting an `exporterKey` here
would mean revalidating the columns against a definition the caller supplied, which is how a preset
comes to name columns its exporter does not have. Moving one is delete-and-create.

That is also why the service reads the row first, keyed by owner: the columns are validated against
the preset's **own** exporter, which the caller never sends.

## A PATCH that changes nothing is refused

`minProperties: 1` on the body. An empty patch is not a no-op to be answered 200 — it is a request
that says nothing, and answering it successfully would have the client believe something happened.

## 🔴 Two guards under one route, and they fail differently

The read is keyed by owner and so is the update. Dropping the owner from the **read** leaves this
route answering 404 anyway, because `updatePresetForOwner` reports zero rows changed and the service
turns that into the same not-found. So S4's comparison here is watching the write's owner key, while
the same comparison on `GET /{id}` watches the read's.

Worth stating because the obvious reading — "three routes, one guard, three tests of it" — is wrong.
Each of the three comparisons reddens under a different sabotage.

## Scenarios

| #   | Given / When                                                         | Then                                                                                                                                                     | Class      |
| --- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | A rename, then a change of columns on the same preset                | 200 each; the rename survives the re-column, asserted from the row — and a patch naming only the name leaves the columns alone rather than clearing them | round-trip |
| S2  | An empty body; a body naming a column the exporter does not have     | 400 for both, the unknown column named, and the row unchanged after each                                                                                 | validation |
| S3  | 🔴 A rename onto a name this operator already uses for this exporter | 409, and the row keeps the name it had                                                                                                                   | conflict   |
| S4  | 🔴 Another operator's id, and an id that was never issued            | 404 for both, compared byte for byte; the other operator's row is unchanged                                                                              | ownership  |
| S5  | No session; a signed-in customer                                     | 401; 403                                                                                                                                                 | unauth     |

**Not applicable.** `happy` is S1, which carries two different inputs. `forbidden` — there is no 403
on this surface. `notfound` is folded into S4 for the reason the `GET /{id}` document gives.
`feature-gate` — not behind a flag. `locale` — the name is the operator's own text. `list` — a
single row. `pii` — the response is the same renderer the list document asserts over.
`ratelimit` — not metered.

## Perf

`pending`. Benchmarking is serial and belongs to the coordinator.
