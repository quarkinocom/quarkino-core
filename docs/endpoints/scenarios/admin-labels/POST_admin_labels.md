---
id: POST /admin/labels/
auth: admin
feature: "—"
test: test/endpoint/admin/labels.test.ts
dependsOn:
  - POST /admin/auth/login
settings: []
i18n: n/a
notes: "Minting a word the team will use. The key is a machine key and the nesting is capped at two."
---

# POST /admin/labels/ — minting a word the team will use

Creating a label is creating vocabulary, and the constraints exist to keep a label from turning into
something else.

**The key is a machine key.** `^[a-z][a-z0-9_]*$`, refused with 422 rather than normalised, because a
key is what a saved view, a bulk action and an import all name. Silently lower-casing "Needs Photos"
would produce a label whose key nobody can predict from what they typed.

**Nesting is capped at two levels.** "Authentication" with "awaiting" and "failed" under it is useful;
unbounded nesting is a tree nobody can render and a recursive read nobody bounded.

**An empty `applicableOwnerTypes` means every declared owner type; a non-empty one is a closed list.**
Stored as an empty array rather than null — a null would read as a question nobody answered, and this
one is answered.

## 🔴 The depth check is not a cycle check, and that is load-bearing

`assertDepth` walks upward from the proposed parent and counts. It is sufficient **only** because a
label's parent is written once: `createLabel` is its sole writer and there is no re-parent path, so the
tree can only be built downwards and a tree built downwards has no cycles to find.

The moment a re-parent endpoint exists this function does not merely miss a cycle, it **accepts** one:
moving `A` under its own descendant `D` walks up from `D`, passes `A`, reaches `A`'s current parent and
terminates at the root inside the bound. The cycle exists only after the write, and the next walk
through it reports `label.too_deep` about a tree whose actual defect is that it has no top.

`test/unit/label-tree-immutability.test.ts` fails first and says so, which is why this document records
the constraint rather than a scenario: the guard belongs where a re-parent would be written, not here.

## Scenarios

| #   | Given / When                                                                                           | Then                                                                                                                                      | Class              |
| --- | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | a bare label, and a fully furnished one with a colour, a description, two owner types and a sort order | 201 for both; each read back from the row with every field as written, and the bare one carrying `[]`, `0` and nulls rather than absences | happy · round-trip |
| S2  | `key: "Not Snake"`                                                                                     | 422 `VALIDATION_FAILED` naming `key` — refused, never normalised                                                                          | validation         |
| S3  | a key that already exists                                                                              | 409 `CONFLICT` naming the key                                                                                                             | conflict           |
| S4  | `applicableOwnerTypes: ["entries", "odrers"]`                                                          | 422 naming `applicableOwnerTypes`; nothing is written                                                                                     | validation         |
| S5  | a body with no `name`, and a body with an undeclared property                                          | 400 `REQUEST_VALIDATION` for both — the schema refuses the shape before any rule runs                                                     | validation         |
| S6  | a third level under an existing child                                                                  | 409 `CONFLICT`, `label.too_deep`, naming the cap                                                                                          | conflict           |
| S7  | a guest, then a signed-in customer                                                                     | 401, then 403; no label is written                                                                                                        | unauth · forbidden |

**Not applicable.** `notfound` — the create takes no identifier, and a `parentId` that does not resolve
answers 404 through `assertDepth`, which S6's sibling path covers at the unit level. `ownership` — the
vocabulary is instance-wide. `list`, `locale`, `pii`, `feature-gate`, `ratelimit` — a write behind a
capability, at the shared authenticated-write tier, carrying no personal data and no prose.

## What the sharp ones are sharp about

**S1 is two payloads on purpose.** The bundle contract asks for two different inputs rather than one
golden case, and here the difference is load-bearing: the bare label is what proves the defaults are
defaults — `applicableOwnerTypes: []`, `sortOrder: 0`, `colour: null`, `parentId: null` — and a single
furnished fixture would never exercise any of them.

**S5 exists because three checks live in the schema and three in the service, and only one order is
correct.** `additionalProperties: false` and the required fields are refused by Fastify with a 400,
before `KEY_PATTERN` or the duplicate check ever run. Asserting the 400 pins that order; without it, a
change that moved the shape check into the service would turn every one of these into a 422 and no
test would object.
