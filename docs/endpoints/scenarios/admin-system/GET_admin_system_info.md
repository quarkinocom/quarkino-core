---
id: GET /admin/system/info
auth: admin
feature: "—"
test: test/endpoint/admin/system-info.test.ts
dependsOn:
  - POST /admin/auth/login
settings: []
i18n: n/a
notes: "Developer tier only: the commit, the Node version and the migration names fingerprint the build. A super_admin is refused like anyone else."
perf:
  notBenchable: "two reads of `_prisma_migrations`, one of `instance_upgrades` and a directory listing; a bench would measure the migration count, which is not a property of the endpoint"
---

# GET /admin/system/info — what this instance is running

"What is this instance running?" used to need SSH and `docker inspect`. This endpoint answers it for the
developer (M74 T74.5, #1149 D7): the release version, the commit and the build date the image was built
with, the Node version, the schema against the build, and the kernel and each enabled module with the
feature keys it brings (IDEA-70.1, #1169).

- **Tier:** developer (`instance:manage`, D74.7). `super_admin` never holds it.
- **Test:** `test/endpoint/admin/system-info.test.ts`
- **Whose:** the instance's. An operator acting for one organisation is 403 `organization.instance_only` (#222), covered by `test/endpoint/_meta/instance-writes.test.ts`.

The version comes from the image (`QUARKINO_VERSION`, `QUARKINO_COMMIT`, `QUARKINO_BUILD_DATE`, baked by
the `Dockerfile` from `scripts/release/image.ts`'s build args), read in one place, `src/version.ts`. A
development checkout reports `0.0.0-development` and the checkout's commit (D-005 §7).

`migrations.unknown` above 0 is a database newer than the code: the rollback mode D-005 §6 describes.

`lastUpgrade` is the newest `quarkino upgrade` run (M74 T74.8), however it ended, and whether ops were
told: `notification` is `delivered`, `queued`, `skipped` or `failed`. A failed run names the phase it
stopped at and, for `migrate`, the migration. The database's error text is the CLI's and the row's; it
is not served here.
`deprecatedExtensionPoints` is what this app's modules still contribute to a deprecated extension point
(M76 T76.7): the point, what replaces it, how many entries name it and whose. Empty before an upgrade
that removes one is the answer to look for.

| #   | Given / When                                                                             | Then                                                                                                                                                 | Class     |
| --- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| S1  | a developer, on an image built for `7.31.59`                                             | 200: that version, the commit and build date, `process.version`, the newest migration, 0 pending / unknown / failed, each unit with its feature keys | happy 200 |
| S2  | a guest; an admin with `settings:manage`; a `super_admin`                                | 401; 403; 403                                                                                                                                        | 🔒 authz  |
| S3  | a development checkout, nothing baked                                                    | `0.0.0-development`, the checkout's commit, `buildDate: null`; never a 500                                                                           | edge      |
| S4  | `GET /health`, `EXPOSE_VERSION` unset, then `true`                                       | no `version`; then `version`, and never the commit                                                                                                   | 🔒 leak   |
| S5  | `GET /docs/json` from an image built for `7.31.59`                                       | neither the version nor the commit: `info.version` is the API contract's                                                                             | 🔒 leak   |
| S6  | `src/`                                                                                   | `src/version.ts` is the only reader of the baked variables                                                                                           | contract  |
| S7  | no upgrade yet; then a completed run and a newer failed one                              | `lastUpgrade: null`; then the failed one, with its phase and migration, and not its error text                                                       | edge      |
| S8  | every first-party module; then a module that still fills a deprecated filter point twice | `deprecatedExtensionPoints: []`; then that point, its replacement, `uses: 2` and the module                                                          | edge      |
