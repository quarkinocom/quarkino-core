---
id: POST /admin/inventory/reasons
auth: admin
feature: "—"
test: test/endpoint/admin/inventory-vocabulary.test.ts
dependsOn:
  - GET /admin/inventory/kinds
settings: []
i18n: n/a
notes: "A reason belongs to exactly one kind, and the kind must be one the code declares. An operator cannot mint a system reason."
---

# POST /admin/inventory/reasons — scenarios

- **Auth:** admin · **Permission:** `inventory.config` (reachable from `settings:manage` and from `inventory_config:manage` — #1033)
- **Test:** `test/endpoint/admin/inventory-vocabulary.test.ts`

## The endpoint exists so "water damage" is not a deploy

That is the whole of AC3 on the original milestone: `market_inventory_change_reasons` in the precedent is
a table an operator manages and it has survived years of use, so reasons are rows. What an operator may
NOT do is invent a kind — S2 — or mint a reason the system treats as its own.

**`isSystem` is hard-coded false here**, whatever the body says, and the body schema does not declare it
so a caller cannot try. Only the registry mints a system reason. That matters because `isSystem` is what
makes a reason undeletable and un-deactivatable, so an operator who could set it would be creating rows
nobody can ever retire.

## 🔴 The permission says one thing and the capability graph says another

The route is gated on `inventory.config` and the file's own comment explains why: "letting anyone who may
edit a setting rewrite it would put the shape of every stock report in the wrong hands." But
`settings:manage` is the ONLY capability that expands to `inventory.config`, computed by expanding every
capability in the catalogue. So the separation the route describes does not exist: everyone who may edit
a setting can rewrite the vocabulary, and nobody else can. **#1033.** S9 asserts what is true — a role
holding `settings:manage` passes and a role without it does not — rather than the separation the comment
describes.

## The key is a machine key and the name is prose

`^[a-z][a-z0-9_]*$`, and the refusal names the field. The key goes into every movement row and into every
report that groups by it, so it is the thing that must not change or collide; the name is what an
operator reads and may rewrite freely. The uniqueness is global rather than per kind — S4 — which is a
decision worth stating: `damaged` under two kinds would be two different meanings sharing one word in
every export.

## Not applicable

`list`, `notfound` (no identifier in the route — an undeclared kind is a 422 on a field, not a 404 on a
resource), `ownership` (instance-wide by decision), `feature-gate`, `locale`, `ratelimit` (tier
`authenticated-write`, derived and centrally asserted).

| #   | Given / When                                                                     | Then                                                                                | Class              |
| --- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------ |
| S1  | `{ kind: "written_off", key: "water_damage", name: "Water damage" }`             | 201; the row persisted with `isSystem` false, `isActive` true and `sortOrder` 0     | happy · round-trip |
| S2  | a kind no `MOVEMENT_KINDS` entry declares                                        | 422 `VALIDATION_FAILED` naming `kind`, and no row is created                        | validation         |
| S3  | `Water-Damage` · `1st_try` · `water damage`                                      | 422 naming `key` for each — a machine key, not a label                              | validation         |
| S4  | a key another reason already holds, under a DIFFERENT kind                       | 409 `CONFLICT` — the key is unique across the vocabulary, not within a kind         | conflict           |
| S5  | `{ isActive: false, sortOrder: 5 }` alongside a valid kind and key               | 201 storing both — a reason may be created already retired, for an import           | happy · round-trip |
| S6  | `{}` · a 121-character name · an unknown key · `isSystem: true`                  | 400 `REQUEST_VALIDATION` naming the field in each case                              | validation         |
| S7  | a create, then the reasons list                                                  | the new reason appears under its kind, in sort order — the write reaches the picker | round-trip         |
| S8  | a create, then the audit log                                                     | one `stock_reason.write` row naming the actor, the key and the kind                 | round-trip         |
| S9  | a role with `settings:manage`, then one without, then a customer, then no cookie | 201, then 403 `FORBIDDEN`, then 403, then 401 (#1033)                               | forbidden · unauth |
| S10 | the created body read as raw text                                                | the seven declared fields only; no `passwordHash`, no full email address            | pii                |

## 🔴 S6's last case is the one that would be missed

`isSystem: true` in the body is refused by `additionalProperties: false` — a 400 naming an unknown field,
not a 403 and not a silently ignored key. The service ALSO hard-codes `isSystem: false`, so the property
is guarded twice and breaking either alone leaves S6 green. That is worth knowing rather than
discovering: the sabotage that proves this scenario has to add `isSystem` to the body schema, because
removing the hard-coded false changes nothing while the schema refuses the field.

**Round 2 of #8.** Of two creates of one key at the same moment the second is a `409` `inventory.reason_key_taken` (F-474).
