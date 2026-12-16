---
id: POST /admin/collections/
auth: admin
feature: "—"
test: test/endpoint/admin/collections.test.ts
dependsOn:
  - GET /admin/collections/
settings: []
i18n: n/a
notes: "Mints the handle a surface will render by. Unique per ORGANISATION and not globally — the half a global index would break silently, because it would work perfectly until the second tenant."
---

# POST /admin/collections/ — scenarios

- **Auth:** admin · **Permission:** `collections.create`, reached by `content:manage` · **Tier:** `authenticated-write`, keyed by actor

## The key is a contract, not a label

`key` matches `^[a-z0-9]+(?:-[a-z0-9]+)*$` because a surface addresses the collection by it — it
ends up in a template, a route, or a query string. `Homepage Rail` is not a key any URL can carry,
so the pattern is part of the contract rather than tidiness, and the refusal names the field.

It is unique **per organisation**: `@@unique([organizationId, key])`. Both halves are asserted, and
the second is the one that matters. A global index would work perfectly until the second tenant
tried to build their own `homepage-rail`, and the failure would arrive as "that key is taken" from
an organisation they cannot see — a tenancy leak wearing a 409.

## Two refusals, one of which the index answers

The duplicate check runs **ahead** of the constraint so the editor gets a sentence rather than a 500,
**and** the unique violation is caught behind it, because two concurrent creates both pass the
check. The caller gets the same answer either way, which is the property worth stating: a race must
not produce a different error from the ordinary case, or a client learns to distinguish them.

## Scenarios

| #   | Given / When                             | Then                                                                        | Class                |
| --- | ---------------------------------------- | --------------------------------------------------------------------------- | -------------------- |
| 1   | A key and a title                        | 201, and the row carries them — plus `purpose: null` and `itemCount: 0`     | happy · round-trip   |
| 2   | A key, a title **and** a purpose         | 201, and the purpose is on the row — a second input, not the same one twice | happy · round-trip   |
| 3   | `key: "Homepage Rail"`                   | 400 `REQUEST_VALIDATION`, `details.fields` naming `key`                     | validation           |
| 4   | No `title`                               | 400, `details.fields` naming `title`                                        | validation           |
| 5   | An undeclared property (`position`)      | 400 — refused, never ignored                                                | validation           |
| 6   | The same key twice in one organisation   | 409 naming the key, and the second row is not created                       | conflict             |
| 7   | The same key in **another** organisation | 201 — per-organisation uniqueness, asserted from the other side             | conflict · ownership |
| 8   | A duplicate with `Accept-Language: fa`   | the Persian refusal, `Content-Language: fa`                                 | locale               |
| 9   | No credentials                           | 401                                                                         | unauth               |
| 10  | An operator without `content:manage`     | 403, and nothing is created                                                 | forbidden            |

**Not applicable:** `notfound` (nothing is addressed), `list`, `pii` (the response is a collection
and carries no person), `feature-gate`.

## Why the round-trip reads the row and not the response

A 201 echoing what was sent proves the serialiser works. The assertions read `purpose` back **from
the row**, including the `null` case, because a nullable column silently dropped by a mapper is
invisible in a response that never promised to carry it — and `purpose: null` on the way in is a
value, not an absence: the schema types it `["string", "null"]` precisely so an editor can take a
note back off.
