---
id: POST /admin/content-fields/{id}/deactivate
auth: admin
feature: "—"
test: test/endpoint/admin/content-fields.test.ts
dependsOn:
  - POST /admin/content-fields/
  - GET /admin/content-fields/
settings: []
i18n: error messages only
notes: "The safe half of the delete pair. Declares `content_types.edit` — it declared `.create` until #865; unobservable either way today, because all five actions expand from one capability."
perf:
  notBenchable: "idempotent by a column write; every request after the first measures the no-op rather than the transition"
---

# POST /admin/content-fields/{id}/deactivate — scenarios

- **Auth:** admin · **Permission:** `content_types.edit`
- **Depends on:** `POST /admin/content-fields/`, `GET /admin/content-fields/`
- **Test:** `test/endpoint/admin/content-fields.test.ts`

## Retirement, which is the answer to everything `DELETE` refuses

This flips one boolean. What makes it the important half of the pair is what it does **not** do:
no join row is removed, no entry value is touched, and `GET /{id}` keeps answering 200. A retired
field leaves the picker, so nothing new can be built on it, and every entry already built on it stays
readable. `DELETE`'s 409 is, in effect, a pointer to this endpoint.

So the assertion that matters is not the 200 — it is the **four surfaces afterwards**, together:
the picker no longer offers it, `includeInactive=true` still does, the record still reads by id, and
the content type it was attached to still lists it. A test that stops at `isActive: false` in the
response would pass against an implementation that also detached the field, which would be a data
loss dressed as a retirement.

## `content_types.create` on a route that changes an existing row (#865 — fixed)

The route declared `can_create` — `fastify.requirePermission("content_types.create", …)` — where its
siblings declare `.edit` for a change and `.destroy` for a removal. Deactivating is neither creating
nor destroying; it is the clearest `.edit` on the file, and that is what it declares now.

The fix is **unobservable**, in both directions: all five `content_types` actions expand from the
single `content:manage` capability, and `permissionsForCapabilities` expands from the coarse set
only, so no role can hold `.create` without `.edit`. No scenario here changes, and none could — a
test written against today's behaviour passes whichever permission the route names. It becomes a real
privilege boundary the day the fine permissions are grantable, which is the stated direction in
`legacy-aliases.ts` ("a role that wants the two apart grants the fine permissions directly"), and on
that day an operator granted `.create` to add fields would also have been able to retire existing
ones.

The sweep #865 asked for went with it: `POST /admin/content-types/{id}/fields` moved to `.edit` on
the same reasoning, and the detach beside it deliberately kept `.destroy`.

## Lenses

- **operator** — claimed there is no way back: nothing in this bundle re-activates a field. True —
  `PATCH { isActive: true }` is the route, and it is not obvious from the deactivate endpoint's
  existence. Recorded; S4 asserts the reverse path works, so at least it is proven to exist.
- **ui** — claimed the picker and the record must disagree after this call, and the panel needs both.
  Survives → S2 and S3.
- **customer / super-admin / ux** — dismissed. No user object, no tenant column, no flag.

| #   | Given / When                                                      | Then                                                                                                                   | Class              |
| --- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | an active field                                                   | 200 with `isActive: false`, and the row really carries `false`                                                         | happy + round-trip |
| S2  | 🔴 the same field afterwards, across four surfaces                | absent from `GET /`; present with `includeInactive=true`; 200 from `GET /{id}`; **still attached** to its content type | round-trip         |
| S3  | a second field, deactivated after the first — a different subject | 200; the first field's state is untouched                                                                              | happy + round-trip |
| S4  | 🔴 `PATCH { isActive: true }` on the deactivated field            | 200 and it returns to the picker — retirement is reversible                                                            | round-trip         |
| S5  | deactivate the same field twice                                   | 200 both times; idempotent, and the row is unchanged by the second                                                     | conflict           |
| S6  | an id that does not exist; then an id that is not a cuid          | 404 both times, standard envelope, never a 500                                                                         | notfound           |
| S7  | no cookie; then a garbage token                                   | 401 both times, and the field is **still active** afterwards                                                           | unauth             |
| S8  | an admin holding `media:manage` instead of `content:manage`       | 403, and the field is still active                                                                                     | forbidden          |

**Not applicable:** `validation` (no body, no query), `list`, `ownership` (no owner column),
`feature-gate` (unflagged), `locale` (authored label echoed), `pii` (no user object), `ratelimit`
(admin default only).
