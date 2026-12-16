# #12 — Golden-fixture parity via `migrate reset` + seed, and the install step nothing ran

**Branch:** `fix/12-install-seed-parity` · **Base:** `c6a4750b`
**Issue:** #12 (M53), open since 2026-08-20 — the last open issue in its milestone.

## Summary

M29 T29.20 AC1 left a manual confirmation behind: reset a database from empty, re-seed, and prove
the money responses still match the pre-M29 golden fixtures. It was never executed, because
`prisma migrate reset` is gated on `PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION` and the issue said
not to run it without an explicit go for this task.

The owner gave that go on **2026-09-08**, with one condition that changed the shape of the answer:
run it against a **throwaway** database rather than the dev one. Same proof, no risk to local data.

It found no drift — and finding no drift is not the outcome worth reporting. **What the run found is
that the first three things a fresh install does are executed by nothing in this repository**, and
that is now a test.

## What was actually run

`quarkino_core_reset_probe`, created for this and dropped afterwards, on the same instance as dev
(`localhost:5435`) but never dev itself — a guard asserted the database name differed before either
command ran.

```
DATABASE_URL=…/quarkino_core_reset_probe  npx prisma migrate reset --force     → exit 0
DATABASE_URL=…/quarkino_core_reset_probe  npm run prisma:seed                  → exit 0
```

with `ADMIN_EMAIL` / `ADMIN_PASSWORD` / `DEVELOPER_EMAIL` / `DEVELOPER_PASSWORD` set to throwaway
values, deliberately: without them `seedAdmin()` takes its "not set — skipping" branch and the run
proves nothing about the path an operator actually takes.

**Date: 2026-09-08. Commit tested: `c6a4750b`.** (AC 6.)

## The result, read from the catalogue rather than from the ORM

| what                                          | AC  | result                                                                                                  |
| --------------------------------------------- | --- | ------------------------------------------------------------------------------------------------------- |
| migrations replayed against an empty database | 1   | **252 applied · 0 unfinished · 0 rolled back** — and 252 directories on disk                            |
| `users_enrol_in_root_organization`            | 4   | present, `tgenabled = 'O'`                                                                              |
| `entries_search_vector_trg`                   | 4   | present, `tgenabled = 'O'`                                                                              |
| `terms_search_vector_trg`                     | 4   | present, `tgenabled = 'O'`                                                                              |
| `organizations_forbid_root_delete`            | 4   | present, `tgenabled = 'O'`                                                                              |
| install admin                                 | —   | created, `role = ADMIN`, hash is `argon2id`, verifies against the supplied password and rejects another |
| its role grant                                | —   | `super_admin`                                                                                           |
| its dashboard                                 | —   | 6 widgets                                                                                               |
| developer account                             | —   | created, distinct account, holds `developer`                                                            |
| the instance                                  | —   | 252 countries · 94 settings · 49 entries · 114 notification events · 1 organisation · 5 memberships     |
| `revalidate_allow_private_network` (#757)     | —   | seeded, `false`, `BOOLEAN`, group `frontend`                                                            |

Three of the four checks read `pg_trigger`, `pg_class` and `_prisma_migrations` directly rather than
through the Prisma client, because a client that generates its own view of the schema cannot falsify
a claim about the schema.

**AC 2 — money parity — is not asserted here and does not need to be.** It stopped being a manual
check on 2026-08-31: `test/integration/order-money-golden-master.test.ts` pins every order path's
charges against `test/fixtures/order-money-golden-master.json` on every gate run, compared on
minor-unit integers. A one-off diff would be a weaker version of something already continuous.

## 🔴 The finding

`seedInstance()` runs on every gate — `demo-instance.test.ts` calls it and then walks every admin
list surface. But it reaches it through `seedDemoInstance`, and `withoutInstallOperators` in
`scripts/dummy/demo.ts` **deletes `ADMIN_EMAIL`, `ADMIN_PASSWORD` and `DEVELOPER_*` from the
environment first**. That is correct for a demo — a demo box must not carry the operator's real
address — and it means:

- `seedAdmin()` takes its skip branch on every run,
- `adminId` comes back `null`,
- and both statements guarded by it — `assignSystemRole(adminId, "super_admin")` and
  `seedDashboard(prisma, adminId)` — are skipped with it.

So the account a fresh instance is opened with, the grant that lets it do anything at all (since #537
an admin holding no role can do nothing), and the screen it lands on were covered by no test, on any
runner. That is the shape M53 already met once: `npm run prisma:seed` on a fresh `.env` used to die
with `ENCRYPTION_KEY is not set` **after** writing the admin row and printing a one-time password —
a defect that lives precisely in a path nobody runs.

`test/integration/install-seed.test.ts` runs `seedInstance()` with the operator environment set, on a
reset database, in **~5 seconds**. It asserts the row is _usable_ rather than _present_: the stored
hash's first PHC field is `argon2id`, it verifies against the password the environment supplied, and
it rejects a different one. A seed that stored the password in the clear, or hashed the wrong string,
produces a row either way — and the operator finds that out at the first login, on the instance.

| sabotage                                    | result                                        |
| ------------------------------------------- | --------------------------------------------- |
| the `super_admin` grant removed             | ✅ fails, naming the branch                   |
| the starter dashboard skipped               | ✅ fails                                      |
| `ADMIN_EMAIL` ignored, so `seedAdmin` skips | ✅ five fail                                  |
| the password stored unhashed                | ✅ fails                                      |
| the seed stopped after the two accounts     | ✅ four fail, including the non-vacuity check |

The last one is why the non-vacuity check exists: every other assertion is about two rows, and all of
them would still pass if `seedInstance` had thrown after writing them.

## Testing & verification

**The gate is green — 10 of 10 commands.** `863` test files, `8,930` passed / `8` skipped
(`8,938`) — one file and seven tests more than `main`. `spec:diff` passes without
`--allow-breaking`: the branch adds a test and a report and touches no endpoint, so there is no
`docs/api-versioning.md` row and no `breaking-change` label.

One note on the run, because it is the kind of thing that reads as a defect and is not. The first
gate on this branch reported `test → exit 143` — SIGTERM, from outside the gate — with the log
ending at the harness's own startup lines; nothing had run, let alone failed. It also failed
`format:check` on `tools/project-mcp/knowledge/99-notes.md`, an uncommitted working-tree file that
is no part of this branch (`prettier --check .` reads the tree, not the index). The file was
formatted and the gate re-run whole rather than resumed.

## Also worth knowing (no change needed)

**Prisma 7's `migrate reset` no longer runs the seed.** `prisma.config.ts` declares
`migrations.seed = "tsx prisma/seed.ts"`, and the reset log mentions seeding zero times; the option
is honoured by `prisma db seed` only, and `--skip-seed` / `--skip-generate` are gone from the
command's flags. Every document in this repository already says `migrate reset && npm run seed`, so
nothing is wrong — but a reader who expects Prisma 6's behaviour would get an empty database and no
warning.

## Migrations & ops

None. No schema change, no seed change — the issue's own constraint, and the probe confirmed the seed
needs none.

## Security 🔒

The probe ran against a throwaway database with throwaway credentials; no real operator address or
password was written anywhere. The new test asserts the install's password handling is argon2id and
verifiable, which is the security-relevant half of what was uncovered.

## Reviewer guide

`test/integration/install-seed.test.ts` — and specifically its header, which explains why a path that
runs on every gate was nevertheless untested. Then `withoutInstallOperators` in
`scripts/dummy/demo.ts:255`, the deletion that causes it.

## Refs

Closes #12

## Checklist

- [x] All ACs met or accounted for: 1 and 4 verified on the probe, 2 continuous since 2026-08-31, 5 the gate, 3 not reached (no drift), 6 recorded above
- [x] Green gate: 10 of 10 — 8,930 tests
- [x] Five sabotages on the new guard, every one red
- [x] No schema change and no seed change, per the issue's own constraint
- [x] The probe database was dropped afterwards; dev was never touched
- [x] No AI trace
