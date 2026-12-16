---
id: GET /admin/export-destinations/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/export-destinations.test.ts
dependsOn:
  - GET /admin/export-destinations/
settings: []
i18n: n/a
notes: "A foreign id and an invented one are compared as BODIES, not as status codes — a 403 on the foreign one would confirm it exists."
---

# GET /admin/export-destinations/{id} — scenarios

- **Auth:** admin holding `settings:manage` · **Test:** `test/endpoint/admin/export-destinations.test.ts`

## The refusal that must not be a confirmation

Another organisation's destination is a **404**, never a 403. A 403 says "this exists and you may
not", which on a resource whose id is a cuid is the only hard part of finding one.

Asserting that both answers are 404 is not the property. The property is that they are the **same
answer**, so `S11` compares the two response bodies whole — a message reading "you may not view this
destination" would satisfy every status-code assertion while restoring the oracle in prose.

The credential assertions are the four-part ones described in
[`POST_admin_export-destinations.md`](./POST_admin_export-destinations.md); the read is one of the four
responses they run over, and the re-seal sabotage that justified the shape half was caught on **this**
endpoint's body.

| #   | Given / When                         | Then                                                           | Class     |
| --- | ------------------------------------ | -------------------------------------------------------------- | --------- |
| S11 | a destination this organisation owns | 200 carrying it                                                | happy 200 |
| S11 | a foreign id and an invented id      | 404 both, byte-identical bodies                                | notfound  |
| S2  | the read response                    | no credential in value or in shape; the fingerprint is correct | pii       |
| S18 | no credential                        | 401                                                            | unauth    |
| S19 | an operator holding `content:manage` | 403                                                            | forbidden |

**Not applicable:** `validation` — the only input is a path parameter bounded at 64 characters, and an
id that does not match is the `notfound` case. `conflict`, `round-trip` — read-only. `list`, `locale`,
`ratelimit`, `ownership` as for the create.

**Perf:** pending — the coordinator benches per area after merge.
