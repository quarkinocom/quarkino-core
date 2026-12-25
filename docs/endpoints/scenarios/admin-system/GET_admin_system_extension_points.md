---
id: GET /admin/system/extension-points
auth: admin
feature: "—"
test: test/endpoint/admin/system-extension-points.test.ts
dependsOn:
  - POST /admin/auth/login
settings: []
i18n: n/a
notes: "What THIS app composed, a project's modules included and a disabled module's absent. docs/extension-points.md is the first-party picture; this is the instance's."
perf:
  notBenchable: "reads the composition already built at boot and the two M71 registries; a bench would measure how many entries the modules contribute, not the endpoint"
---

# GET /admin/system/extension-points — what the running app composed

`docs/extension-points.md` describes every first-party module's contributions. An instance running a
project's own modules, or with a module switched off, composes something else, and the developer had no
way to see it (IDEA-72.1, #1199). This endpoint lists every slot of `SLOT_CATALOGUE` and, for each open
one, the entries this app composed, each with the kernel or module that contributed it (M74 T74.5).

- **Tier:** developer (`instance:manage`, D74.7).
- **Test:** `test/endpoint/admin/system-extension-points.test.ts`
- **Whose:** the instance's. An operator acting for one organisation is 403 `organization.instance_only` (#222), covered by `test/endpoint/_meta/instance-writes.test.ts`.

Reference data and recipes keep registries of their own (M71), so they are read from
`buildReferenceRegistry` and `buildRecipeRegistry`; every other open slot from the composition.

| #   | Given / When                                              | Then                                                                                                 | Class     |
| --- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | --------- |
| S1  | a developer, every module enabled                         | every catalogue slot in order; entries for each open slot, null for a planned one; all four owners   | happy 200 |
| S2  | a developer, an app of `content` alone                    | the same slots; no entry owned by `commerce` or `engagement`                                         | edge      |
| S3  | a guest; an admin with `settings:manage`; a `super_admin` | 401; 403; 403                                                                                        | 🔒 authz  |
| S4  | a developer, every module enabled, then `content` alone   | `points`: every slot, event, filter point, strategy slot and decoratable, with stability and `since` | happy 200 |
