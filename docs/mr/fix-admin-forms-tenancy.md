## Summary

Two critical defects met on one function. An administrator of one organisation could read, edit and
delete another organisation's form, and deleting a form removed every submission it had ever
collected. Together they meant an administrator of another tenant could destroy a tenant's entire
lead history for a form.

Both were found by the M30 round's L7 lane during endpoint QA of the form-builder surface, filed as
#846 and #847, and left unfixed there by rule 4. This is the fix.

## Scope

`fix/admin-forms-tenancy`, four commits. Three of them are the round's own tooling and are unrelated
to the security fix — they are here because they are small and the round is live.

- **#846 / #847** — `form.repository.ts`, `form-submission.repository.ts`, `form-admin.service.ts`,
  `form-admin.controller.ts`, the two `form` message files, one new integration test, one registry
  correction.
- **The round's tooling** — `scripts/worktree/new.sh`, `.claude/commands/do-bundle.md`,
  `.claude/skills/parallel-sessions/SKILL.md`, `docs/milestones/M30-parallel-round.md`,
  `scripts/endpoint-inventory/bundles.ts` and the regenerated milestone document.

## 🔴 Merge order

**This branch merges before !157.** That branch carries T30.53 and T30.54 and has three scenarios
skipped and written to the contract this change introduces — a 409 on deleting a form with
submissions, and a 404 on another organisation's form for GET and PATCH. Merging !157 first is not
dangerous, the scenarios simply stay skipped, but it would be claiming coverage that is not yet
exercised.

## Key changes

**#846 — the admin reads take an organisation.** `getForm`, `editForm` and `removeForm` took none,
so they could not narrow: `findFormById` is `findUnique({ where: { id } })` and nothing narrowed
after it. `listFormsPage` beside them applies `whereForOrg`, which is why the LIST was correct the
whole time and the surface behaved exactly like a tenant-isolated one right up to the moment
somebody used an id. Two of the disclosed columns are worse than the rest: `notifyEmails` is where a
tenant's leads are sent, and `honeypotKey` is the hidden field name their public form uses to catch
bots, so knowing it is what lets a spammer fill every field except that one.

`findFormByIdForOrg(id, organizationId)` is a new function rather than an argument on the old one,
because the old one has a legitimate remaining caller — `delivery-window.service.ts`, which resolves
the form a shipping method points at as the system rather than as an organisation. `findFirst`
rather than `findUnique`, because a unique lookup cannot take a second predicate.

A foreign form answers **404**, not 403: a 403 would confirm the id exists, and a real operator has
no way to know another tenant's id either way.

**#847 — deleting a form no longer deletes what it collected.** `FormSubmission.form` is
`onDelete: Cascade`, so DELETE answered 204 and removed every name, address, answer and reply
thread, reporting no count. `removeForm` now counts and answers **409 `form.form_has_submissions`**.

The contrast one function above is the argument: `removeField` counts its assignments and answers
409, and `FormField.field` is `onDelete: Restrict` — the field _vocabulary_ was protected by the
database and the customer's _data_ was not.

A soft delete was considered and rejected: a column, a migration, and a new obligation on every read
in this surface to remember to exclude a tombstone. The retire path already exists —
`FormStatus.DISABLED`, which `submitForm` already honours by accepting only `PUBLISHED` — so a form
that should stop collecting is disabled, and deletion stays for forms that never collected.

**The registry correction, which is the interesting part.** `organization-scope-reads.test.ts`
exempted `form.repository.ts → findFormById` as "six callers including the public spec read and the
shipping delivery-window service". Every word was true about a **different function**: the public
spec read calls `spec.repository.ts → findFormById`, an identically-named read over `SpecForm`,
which is `global_()` and correctly unscoped. The `Form` one had four call sites — the three admin
reads and delivery-window.

So the exemption was accurate, therefore read as considered, and therefore covered three callers
nobody had considered. The entry now states what is true of its one remaining caller, with the
history above it, because the next person to widen an exemption should meet the incident rather than
the rule.

The new `countSubmissionsForForm` is declared in `DELIBERATELY_UNSCOPED` with its own reason: the
count guards a **cascade**, the cascade is defined by `form_id` alone, so it must see exactly the set
the database would delete. That registry caught it and refused to let it through undeclared, which
is the system working.

**The round's tooling.** Three defects the lanes found in it, all mine. The provisioner printed
`connection_limit: command not found` on every run — a backtick in prose inside an unquoted heredoc,
reported independently by two lanes. The `do-bundle` command's positional placeholders rendered the
worktree number where the issue number belonged, so a session was told to claim a closed,
out-of-scope issue; nothing would have refused it, because `issue-status.mjs` succeeds loudly on any
issue that exists and the `#` requirement guards the _shape_ of the target rather than its value.
And `perf: pending` is not a field — `parseScenarioDoc` reads only `perf.notBenchable` — so five
lanes were writing something silently ignored.

Plus one generated overstatement: a bundle's "Current state" line said six endpoints were "already
reached by a test under `test/endpoint/`" when the only such file enumerates seventeen routes to
prove a support session is refused on them. The measurement is right and the sentence was not, so
the sentence now ends "Reaching a path is not covering it".

## Testing & verification

`test/integration/form-admin-tenancy.test.ts` — 11 tests, at the service rather than over HTTP,
because the defect _is_ the signature: no route-level guard would have helped, and a route test
would prove the guard rather than the read. It also does not collide with the L7 lane's files, which
were being written at the same time.

Two sabotages, each with its prediction written before the run and its anchor asserted unique:

| Sabotage                                     | Predicted            | Observed            |
| -------------------------------------------- | -------------------- | ------------------- |
| the scoped read stops applying `whereForOrg` | the five #846 tests  | exactly those five  |
| the delete stops counting submissions        | the three #847 tests | exactly those three |

The first attempt at the second sabotage produced a wrong prediction, and the reason is worth
recording: `git checkout --` restores from the index, and the fix was not yet committed, so the
restore deleted the fix rather than the sabotage. Redone against a committed tree.

`npm run typecheck` (four tsconfigs) clean. `npx vitest run test/endpoint/_meta/` — 21 files, 146
tests. Full gate on the branch: see the comment below, added when it finished.

## Behavior / compatibility

Three behavioural changes on shipped endpoints, all refusals that were previously successes:

- `GET`, `PATCH`, `DELETE /admin/forms/{id}` answer **404** for a form owned by another
  organisation. Previously 200 / 200 / 204.
- `DELETE /admin/forms/{id}` answers **409** when the form holds submissions. Previously 204.

A single-organisation instance sees only the second. Nothing that was correct stops working.

## Migrations & ops

None. No schema change, no column, no backfill.

## Security 🔒

This is the security fix. Cross-tenant read, write and destructive delete on an org-scoped model,
plus unbounded cascade deletion of customer personal data. No new surface; two message keys added in
both locales.

## Reviewer guide

`removeForm` in `src/services/form/form-admin.service.ts` — both defects met there and its comment
carries the whole argument. Then the exemption in
`test/endpoint/_meta/organization-scope-reads.test.ts`, which is why neither was caught.

## Refs

Fixes #846. Fixes #847. Related: #850 (the same read shape on `/admin/orders/{id}`, not yet
reproduced), #826 (its mirror — a write pinned to the root organisation), #823 and #845 (the same
registry failure in a different file), #818, #820, #837, #853, #854.

## Checklist

- [x] Both defects reproduced, fixed and guarded
- [x] Guards proved against the broken code, predictions written first
- [x] Registries green
- [x] No AI trace
