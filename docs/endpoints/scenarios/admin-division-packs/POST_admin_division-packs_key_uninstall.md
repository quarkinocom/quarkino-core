---
id: POST /admin/division-packs/{key}/uninstall
auth: admin
feature: "—"
test: test/endpoint/admin/division-packs.test.ts
dependsOn:
  - POST /admin/division-packs/{key}/install
settings: []
i18n: —
notes: "🔴 Never deletes a place something still names: an address, a shipping zone, a promotion's rule, or an operator's own place under it. Those are retired, with the pack's places above them."
---

# POST /admin/division-packs/{key}/uninstall — scenarios

- **Auth:** admin · **Permission:** `division_packs.destroy`
- **Test:** `test/endpoint/admin/division-packs.test.ts`; the plan: `test/integration/division-pack-apply.test.ts`

## A dry run first

`dryRun=true` answers 200 with what the job would do and writes nothing: how many places are deleted,
how many retired, how many of each reason, and `namesKept`: the country's existing provinces the
pack named, which stay with the names it gave them. Without it, 202 and the job. The job forgets the
pack's ledger, so installing it again creates its places again; a place it retired stays retired.

| #   | Given / When                                                       | Then                                                                                      | Class              |
| --- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- | ------------------ |
| S8  | `dryRun=true` on an installed `ir`                                 | 200, every city to delete, nothing retired, the 31 provinces' names kept; nothing changes | happy              |
| S9  | the uninstall                                                      | 202 `UNINSTALLING`; after the job, `install: null`, no place left                         | happy · round-trip |
| S10 | a pack not installed · `ir` while its neighbourhoods are installed | 409 `division_packs.not_installed` · 409 `division_packs.required_by`, the dry run too    | conflict           |

**Not applicable.** `feature-gate`, `pii`, `ratelimit`.

**Perf:** not benchable here.
