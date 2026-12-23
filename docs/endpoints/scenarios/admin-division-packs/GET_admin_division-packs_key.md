---
id: GET /admin/division-packs/{key}
auth: admin
feature: "—"
test: test/endpoint/admin/division-packs.test.ts
dependsOn:
  - GET /admin/division-packs/
settings: []
i18n: the title and description in the request locale, else English
notes: "What the panel polls while a job runs: install.status moves from INSTALLING or UNINSTALLING to INSTALLED, FAILED (with error) or, after an uninstall, install null."
---

# GET /admin/division-packs/{key} — scenarios

- **Auth:** admin · **Permission:** `division_packs.view`
- **Test:** `test/endpoint/admin/division-packs.test.ts`

The list's item for one pack, plus `inTree`: how many of the pack's places the tree holds now, and
how many of them are retired.

| #   | Given / When                                 | Then                                                           | Class                 |
| --- | -------------------------------------------- | -------------------------------------------------------------- | --------------------- |
| S4  | `Accept-Language: fa`                        | 200, the Persian title; `inTree` zero before an install        | happy · locale        |
| S5  | a key the image does not carry · `Not_A_Key` | 404 `division_packs.not_found` · 400                           | notfound · validation |
| S6  | after an install's job                       | `install` INSTALLED at the image's version, its places counted | round-trip            |

**Not applicable.** `conflict`, `feature-gate`, `pii`, `ratelimit`.

**Perf:** not benchable.
