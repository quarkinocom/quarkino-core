---
id: GET /admin/upload-policies/
auth: admin
feature: "—"
permission: media.list
test: test/endpoint/admin/upload-policy-endpoints.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "🔴 Hosts the AC 1 scenario. The route names `media.list`, but no actor can be refused it without also being refused the other six — `media:manage` is the only capability granting any media permission and it grants all of them (#1024)."
---

# GET /admin/upload-policies/ — scenarios

For an operator acting for one organisation `assetCount` is left out, since it counts everybody's (#222), covered by
`test/endpoint/_meta/instance-writes.test.ts`.

- **Auth:** admin, `media.list` · **Test:** `test/endpoint/admin/upload-policy-endpoints.test.ts`

## Scenarios

| #   | class        | actor                     | expectation                                                         |
| --- | ------------ | ------------------------- | ------------------------------------------------------------------- |
| S1  | happy · list | `media:manage`            | 200; the page envelope                                              |
| S2  | forbidden    | a role really without it  | 403                                                                 |
| S3  | 🔴 forbidden | both, across all 7 routes | one gate, whatever the routes name (AC 1, #1024)                    |
| S4  | happy        | `media:manage`            | `assetCount` per policy, as the single read, 0 for one with no file |

S3 is asserted once, here, and covers every route in the bundle.

## 🔴 AC 1 cannot be witnessed, and the scenario says so instead of pretending

AC 1 asks for an operator who may add a photo to the library and may **not** decide what any file is
allowed to be. **No such actor is expressible.** Measured by expanding every capability through
`permissionsForCapabilities`:

| capability     | media.list | media.view | media.config | media.create |
| -------------- | ---------- | ---------- | ------------ | ------------ |
| `media:manage` | yes        | yes        | yes          | yes          |

Nothing else grants any of them, and a role cannot hold a fine permission directly — `resolveGrants`
reads `RoleCapability` rows and there is no `RolePermission` model. So the three distinct gates the
routes declare (`media.list`, `media.view`, `media.config`) are one gate in practice: every actor
passes all seven or none.

The scenario therefore asserts **the fact** — a holder passes all seven, a non-holder is refused all
seven — rather than the criterion. It is what will change when #1024 lands, which is the point of
pinning it now. The route layer needs no change: it already names `media.config` on the four writes,
so it is correct in advance of the capability that would make it bite.

## Actors, and why `asAdmin` is safe here

Unusually, it is. `asAdmin(app, ["media:manage"])` resolves to `editor`, which also holds content,
forms, menus, specs and taxonomy — but none of those grants a media permission, so the
over-resolution cannot widen anything this file asserts. The refusal actor is
`asAdminWithout(app, "media:manage")`, a role that genuinely lacks it, never an admin holding nothing.

## Existing coverage, referenced rather than repeated

`upload-policies.test.ts` applies `describeCrud`, which owns the generic classes for this resource:
401 on read and write, a garbage token, 403, the collection read, an out-of-range page, a clean 404,
create-and-persist, an invalid create naming its field, update, and delete.
