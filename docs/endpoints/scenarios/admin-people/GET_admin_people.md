---
id: GET /admin/people/
auth: admin
feature: "—"
test: test/endpoint/admin/people.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "The acting organisation's people, the same whoever asks. Never a field of the account but the name."
---

# GET /admin/people/ — the people of the acting organisation

- **Tier:** 4 · **Auth:** admin (`users.list` ← `users:manage`, `users:read`) · **p95:** see the bench record
- **Test:** `test/endpoint/admin/people.test.ts`, `test/integration/person-reach.test.ts`

## Who is in it

Whoever did something in the organisation, signed in as themselves. Each unit whose records name a person declares
its own SELECT (`personRelations`), and the list is their union: who, since when, by which contact details, and what
a search finds ([D-013](../../../decisions/D-013-whose-people-an-operator-sees.md)).

## The attack it is built against

A relation opens a person's page, so an operator must not be able to make one. `person-reach.test.ts` tries each:
a draft, a desk order, a ticket on somebody's behalf, a membership, an address typed at the desk.

| #   | Given / When                                                            | Then                                                                  | Class              |
| --- | ----------------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------ |
| S1  | people related by several modules                                       | 200; `relations` with first and last times, contacts from the records | happy + list       |
| S2  | 🔴 the whole body                                                       | nothing of the account but the name                                   | pii                |
| S3  | 🔴 an operator of another organisation; one of the instance acting here | not in it; the very same answer                                       | ownership          |
| S4  | 🔴 `q` with an address only the account has, and with one nobody has    | the same empty page                                                   | ownership          |
| S5  | `sort` by name and by last relation, `page`, `pageSize`                 | 200 in that order, with the right total; an erased account is absent  | list               |
| S6  | an unknown filter or sort                                               | 400                                                                   | validation         |
| S7  | no session, then an operator without the permission                     | 401, 403                                                              | unauth + forbidden |

**Not applicable:** `round-trip`, `conflict` (read-only), `locale`, `feature-gate`, `ratelimit`.
