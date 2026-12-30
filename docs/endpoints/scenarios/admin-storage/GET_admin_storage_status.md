---
id: GET /admin/storage/status
auth: admin
feature: "—"
test: test/endpoint/admin/storage.test.ts
dependsOn: []
settings: []
i18n: en, fa
notes: "A reading of the stores: never cached, each probe bounded to three seconds."
---

# GET /admin/storage/status — scenarios

- **Auth:** admin holding `storage:status`, acting for the instance · **Test:** `test/endpoint/admin/storage.test.ts`

The read the Storage screen opens with (#158, ADR D-010). It names every location the instance
knows (the disk, the environment's bucket and named targets, the panel's) with whether a canary
object answered and how many stored objects of each kind its rows name. A row that names no
location yet is counted under `unrecorded`, which an upgrade empties.

| #   | Given / When                                                                                             | Then                                                                                          | Class     |
| --- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | --------- |
| S9  | two assets recorded at `local`                                                                           | 200 `no-store`; `local` is `disk`, private, reachable, `objects.assets` 2                     | happy     |
| S9  | an upload rule whose target is `archive`                                                                 | `archive` lists it in `uploadPolicies` (id, key, name); `local` lists none                    | happy     |
| S9  | an asset recorded at a name nothing configures                                                           | that name with `configured: false`, not reachable; `local` with `configured: true`            | happy     |
| S1  | no credential                                                                                            | 401                                                                                           | unauth    |
| S1  | an operator without `storage:status`; an operator of a company (not the instance) holding the capability | 403; the second `storage.instance_only`                                                       | forbidden |
| S9  | any instance                                                                                             | `locations` lists every configured location, unpaginated: the ceiling is the number of stores | list      |

**Not applicable:** `validation`, `notfound`: no input. `locale`: no text but error envelopes. `pii`: counts and store names only.

**Round-trip:** S9 reads the rows the test wrote.

**Perf:** pending — the coordinator benches per area after merge.
