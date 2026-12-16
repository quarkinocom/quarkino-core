# Stop writing google_identities one release after M81, then drop it the release after (contract of M81 T81.22)

> Carried over from the previous tracker: issue 1421, opened 2026-10-14. Labels: area::auth-2fa, area::database, persona::security, priority::medium, type::chore.

## What

Stop writing `google_identities` one release after M81, and drop it the release after that: the contract half of M81 T81.22 (#1416).

## Why now

M81 T81.22 (#1416) made Google's identity one of the outside identities. Its release copies every
row of `google_identities` into `external_identities` (provider `google`), reads the new table
only, and still writes the old one, because the release before reads nothing else. The old table
is the contract half, and by `docs/migrations.md` ("Expand and contract") it takes two releases.

## Release N+1 (the release after T81.22's): stop writing. No migration.

- [ ] `src/repositories/identity/external-identity.repository.ts`: `createIdentity` no longer
      mirrors a `google` link; `unlinkIdentityIfNotLast` no longer removes the mirror.
- [ ] `src/repositories/auth/google-identity.repository.ts`: `mirrorGoogleIdentity` and
      `removeGoogleIdentityMirror` go; `GOOGLE_PROVIDER_KEY` moves to `src/services/identity/google.ts`.
- [ ] `src/services/account/merge/kernel-steps.ts`: the move of the copy stays (rows exist until
      the drop), as do the `GoogleIdentity` rows of `personal-data.ts` (erase: delete),
      `kernel-models.ts`, `scoped-tables.ts` and `retention/policy.ts`.
- [ ] `test/endpoint/auth/google.test.ts` S1/S2/S3 and `test/integration/auth.test.ts` read
      `googleIdentity` rows after a sign-in: they move to `externalIdentity` in this release.
- [ ] `rollback_test` green: T81.22's code on this release's database still signs in.

## Release N+2: drop. One contract migration.

- [ ] `DROP TABLE "google_identities"` with `-- contract-of: <N+1>`.
- [ ] The `GoogleIdentity` model and its rows in the five registries above go, with the merge
      step's copy handling and `docs/identities.md` "The table it came from".
- [ ] Upgrade note of `kind: migration`.

## Not to do

- Not both in one release: N+1's rollback target (T81.22's code) writes the table.
