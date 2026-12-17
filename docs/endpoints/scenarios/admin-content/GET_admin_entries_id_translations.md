---
id: GET /admin/entries/{id}/translations
auth: admin
feature: "—"
test: test/endpoint/admin/entry-prices-specs-terms-translations.test.ts
dependsOn:
  - POST /admin/entries/
settings:
  - i18n_active_locales
  - i18n_default_locale
i18n: per-locale
notes: "The availability resource: the sisters that exist plus the enabled locales that do not, so the panel can route to edit vs create. A read gated on content.*.create."
---

# GET /admin/entries/{id}/translations — scenarios

- **Auth:** admin · **Permission:** `content.*.create`
- **Depends on:** `POST /admin/entries/`
- **Test:** `test/endpoint/admin/entry-prices-specs-terms-translations.test.ts`

## The interesting half of this payload is the part that does not exist

`entries` lists the sisters. `missingLocales` lists the enabled locales that have none — and that
is what the endpoint is for. The panel needs to decide, per locale, whether to offer "edit the
Persian version" or "create one", and a payload carrying only what exists cannot answer that. So the
scenarios assert `missingLocales` at least as hard as `entries`, including the case where it is
empty because every enabled locale is covered.

It is derived from the **settings**, not from the group: `getEnabledLocales()` minus the locales
present. Disabling a locale that a sister already occupies therefore removes it from
`missingLocales` without removing the sister — the group keeps a member in a locale the instance no
longer offers, which is correct (the content still exists) and is asserted so that nobody later
"fixes" it into hiding the entry.

## A soft-deleted sister is not in the group

`findSisters` filters `deletedAt: null`, so a deleted translation vanishes from `entries` **and**
its locale reappears in `missingLocales` — the locale becomes creatable again. That is the right
behaviour and it is the answer to the obvious worry raised by #858 (a soft-deleted entry keeps its
slug forever): the slug is held, the **locale slot** is not. A scenario pins it, because the two
halves are decided in different files and could drift apart.

## A read behind a create permission

`content.*.create`, where the link and unlink endpoints beside it take `.edit`. As with the spec
read, the coarse capability grants both today so no outcome changes; recorded, not filed again — the
same shape as **#865**.

## Not applicable

- **round-trip** — a read.
- **conflict**, **feature-gate**, **ratelimit** — no create, no flag, no limiter.
- **list** — a group is not a paginated collection; it is bounded by the enabled locale set.
- **pii** — titles and slugs only; no user is reachable from the payload.

## Scenarios

| #   | Given / When                                               | Then                                                                                     | Class       |
| --- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ----------- |
| S1  | A lone entry in `en`                                       | 200; one member; `missingLocales` contains `fa`                                          | `happy`     |
| S2  | The same entry with a `fa` sister                          | 200; two members ordered by locale; `missingLocales` empty                               | `happy`     |
| S3  | Either sister asked                                        | 200 and the **same** `groupId` and member set — the resource is the group, not the entry | `happy`     |
| S4  | The `fa` sister soft-deleted                               | 200; one member; `fa` is back in `missingLocales`                                        | `happy`     |
| S5  | An unknown entry id, and a soft-deleted entry              | 404 `entry.not_found` both                                                               | `notfound`  |
| S6  | No cookie, then a garbage token                            | 401 both                                                                                 | `unauth`    |
| S7  | An admin holding `media:manage` only                       | 403, disclosing nothing about the entry                                                  | `forbidden` |
| S8  | The response body for any group                            | carries no `passwordHash`, `twoFactorSecret`, token or e-mail                            | `pii`       |
| S9  | `?locale=fa` on the request, and an unknown locale         | 200 either way; the group is not locale-negotiated and never 500s                        | `locale`    |
| S10 | An operator holding none of the entry's `visibleToRoleIds` | should be 404; today 200 with the title and slug — **skipped, #867**                     | `ownership` |

## A sister out of sight (F-046)

A group can hold a sister the caller may not open: restricted to other roles, or in another
organisation joined by a link. It is left out of `entries`. Its locale is **not** listed in
`missingLocales` either, because offering it would end in a conflict on a sister the caller cannot
see.
