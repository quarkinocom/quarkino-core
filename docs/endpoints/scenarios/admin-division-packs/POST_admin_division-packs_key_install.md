---
id: POST /admin/division-packs/{key}/install
auth: admin
feature: "—"
test: test/endpoint/admin/division-packs.test.ts
dependsOn:
  - GET /admin/division-packs/
settings: []
i18n: the places' names in every language the pack carries are written as translations; English is the base name
notes: "🔴 202, not 201: the worker applies the pack. An operator's renamed, translated, moved or deleted place is kept through every update; the provinces with an ISO code are the kernel's and gain only their translations."
---

# POST /admin/division-packs/{key}/install — scenarios

- **Auth:** admin · **Permission:** `division_packs.create`
- **Test:** `test/endpoint/admin/division-packs.test.ts`; the job: `test/integration/division-pack-apply.test.ts`, `test/integration/division-pack-ir.test.ts`

## One call installs and updates

The pack is applied through the reference-data engine, one definition per pack, so its ledger decides:
a place is created once; an untouched place follows a newer version; one an operator renamed,
translated, moved or deleted is left as it is; one a newer version drops is left and counted in the
job's audit entry. A place an operator already made under the same parent with the same name is
adopted, not duplicated, and never overwritten by a later version. A place another source holds
there (an import's, another pack's) stops the install: every such place is collected and listed in
`install.conflicts`, and nothing is written. `?adopt=true` takes over the ones a spreadsheet import
made; another pack's never. The whole pack is one transaction: a job that fails wrote nothing.

| #   | Given / When                                                         | Then                                                                                                                                                                                            | Class                 |
| --- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| S6  | `ir` on a fresh instance                                             | 202, `INSTALLING`, one job queued, an audit entry; after the job, INSTALLED                                                                                                                     | happy · round-trip    |
| S7  | again while it runs · `ir-tehran-neighbourhoods` before `ir`         | 409 `division_packs.busy` · 409 `division_packs.requires`; no second job                                                                                                                        | conflict              |
| S5  | an unknown key                                                       | 404 `division_packs.not_found`                                                                                                                                                                  | notfound              |
| S11 | places an import made stand where the pack's go · then `?adopt=true` | the job: `FAILED`, `install.conflicts` lists every one, nothing written · 202 with `adopt` queued; the job takes them over (the pack's key, the operator's names), INSTALLED, `conflicts` empty | conflict · round-trip |
| S12 | `?adopt=sometimes`                                                   | 400; no job                                                                                                                                                                                     | validation            |

**Not applicable.** `feature-gate`, `pii` (the audit entry names the operator by id, as every
back-office act), `ratelimit`.

**Perf:** not benchable here; the job installs `ir` (1,274 cities) in about 1.5 s on a test database.
