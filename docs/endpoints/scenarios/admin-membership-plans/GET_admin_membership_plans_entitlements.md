---
id: GET /admin/membership-plans/entitlements
auth: admin
feature: "—"
test: test/endpoint/admin/membership-plans.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "Read from the code registry, never from a table — an operator who could add a row here could promise something no read path checks."
---

# GET /admin/membership-plans/entitlements — scenarios

- **Auth:** admin · **Permission:** `membership_plans.list`
- **Test:** `test/endpoint/admin/membership-plans.test.ts`

## Why this endpoint exists at all

So the panel offers a picker rather than a text box. An operator can invent a plan, a category and a
price; they cannot invent an entitlement, because an entitlement nothing enforces is a promise the
server never keeps. The set is declared in `entitlement-registry.ts` and a plan naming a key outside it
is refused.

## 🔴 The assertion that earns its place is the closed loop

Listing keys proves nothing on its own — a test that reads them out and asserts they are strings would
pass against an empty registry, and against one whose keys the create endpoint does not accept.

S2 closes the loop instead: **every key this endpoint offers is accepted by
`POST /admin/membership-plans/`**, driven through the real endpoint rather than compared against an
import. And S3 is the other half — a key this endpoint does **not** offer is refused there. The picker
and the validator agreeing is the property; either alone is a list.

## Each key says where it applies

`surface` and `description` travel with the key, so a plan can say where its promise applies before it
is sold. S1 asserts both are present and non-empty on every row, because a picker whose entries have no
description is one an operator chooses from by guessing.

## Not applicable

- `round-trip`, `conflict`, `notfound`, `list` — a static set with no id, no write and no pagination.
- `locale` — the descriptions are English operator-facing strings; nothing resolves them per locale.
- `feature-gate`, `ratelimit` — no flag, not rate-limited.
- `ownership` — nothing here belongs to an organisation.

## Scenarios

| #   | Given / When                                                                | Then                                                                                        | Class      |
| --- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ---------- |
| S1  | The list, read by an operator                                               | 200; every row has a non-empty `key`, `surface` and `description`, and the set is non-empty | happy      |
| S2  | 🔴 Every key this endpoint returns, sent to `POST /admin/membership-plans/` | every one accepted — the picker and the validator agree, driven through both real endpoints | happy      |
| S3  | 🔴 A key this endpoint does not return                                      | refused by the create with a 422 naming it — the other half of the same loop                | validation |
| S4  | The serialised body                                                         | no credential material, and no key the registry does not declare                            | pii        |
| S5  | No cookie, then a garbage token                                             | 401 both times                                                                              | unauth     |
| S6  | An operator holding `content:manage` and not `settings:manage`              | 403                                                                                         | forbidden  |
