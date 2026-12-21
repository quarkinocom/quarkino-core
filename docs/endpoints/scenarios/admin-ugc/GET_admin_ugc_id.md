---
id: GET /admin/ugc/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/ugc-moderation.test.ts
dependsOn:
  - GET /admin/ugc/
settings: []
i18n: n/a
notes: "🔴 #957 — the organisation id reaches the THREAD query and not the post lookup, so another tenant's row comes back in full while its thread comes back empty. The half-applied predicate is the tell."
---

# GET /admin/ugc/{id} — scenarios

**Labels (F-230).** The answer carries `labels` (`key`, `name`, `colour`, `assignedAt`) beside the record: the labels on it that this operator may use, as the label list shows them; none is `[]`.

- **Auth:** admin · **Permission:** `ugc.view` · **Feature:** none
- **Depends on:** `GET /admin/ugc/`
- **Test:** `test/endpoint/admin/ugc-moderation.test.ts`

## The organisation predicate is applied to one of the two queries

```ts
export async function getUgcForAdmin(id: string, organizationId: string) {
  const post = await findUgcPostById(id);                              // no organisation
  …
  listThreadByRootAllStatuses(rootId, organizationId),                 // organisation applied
```

`findUgcPostById` is `prisma.ugcPost.findUnique({ where: { id } })`. So a moderator acting in
organisation A who asks for one of B's posts is answered `200` with the full row — `bodySource`,
`bodyHtml`, `authorName` and `authorEmail` — while `thread` comes back `[]` because that half of
the read did narrow. An empty thread on a post that plainly has one is the visible symptom of a
predicate applied in one place and not the other.

That is #957, and it is filed rather than fixed: narrowing the lookup changes a repository
signature four services share.

## Why the registry did not catch it, and why that is the interesting part

`test/endpoint/_meta/organization-scope-reads.test.ts` requires every read of an organisation-scoped
model to narrow or to be exempted with a reason. This one is exempted:

> `"ugc-post.repository.ts → findUgcPostById": "public engagement (reactions, replies) as well as moderation."`

The reason is **true**. The function does have public callers, and narrowing it there would be
wrong. What the registry cannot express is that the exemption belongs to the repository function
and not to the four admin services that call it and never narrow afterwards. `findFormById` sits
four lines above it in the same list, carrying the same shape of reason and hiding the same defect
(#846).

## What the detail is for, and what it costs

The payload is the post, its **whole thread at every status** — so a moderator sees the pending and
rejected siblings a public reader cannot — its community reports, and the entry's title. That
breadth is the point of the endpoint and it is also why the missing predicate matters more here
than on a narrow read: one id yields a tenant's conversation and the email addresses in it.

`reports[]` carries `reporterId`, an internal user id. On the moderation surface that is
deliberate: deciding whether a report is retaliatory means knowing whether the same account filed
the last four.

The post in the response carries `authorPrivate`, true when its author made it private; a moderator cannot make such a post public (F-074, `PATCH /admin/ugc/{id}/private`).

## Scenarios

| #   | Given / When                                                         | Then                                                                                           | Class       |
| --- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ----------- |
| 1   | A root post with no replies                                          | 200; the post, `entryTitle`, `thread` holding just itself, `reports: []`                       | `happy`     |
| 2   | A post inside a thread with a pending and a rejected sibling         | 200; `thread` carries all statuses, not only the approved ones                                 | `happy`     |
| 3   | An id no post has                                                    | 404 `NOT_FOUND` in the standard envelope, never a 500                                          | `notfound`  |
| 4   | An id that is not a cuid at all                                      | 404, the same envelope — no Prisma error escapes                                               | `notfound`  |
| 5   | A soft-deleted post                                                  | 404; `deletedAt` is checked in the service, not left to the caller                             | `notfound`  |
| 6   | No cookie, then a garbage token                                      | 401 both times                                                                                 | `unauth`    |
| 7   | An admin holding `content:manage` only                               | 403 `FORBIDDEN`                                                                                | `forbidden` |
| 8   | The same missing id with `accept-language: fa`                       | 404 whose message is the Persian string, not the English one                                   | `locale`    |
| 9   | A post authored by a signed-in member                                | no `passwordHash`, `twoFactorSecret`, `recoveryCodes` or token anywhere in the serialised body | `pii`       |
| 10  | 🔴 A moderator acting in organisation A reads one of B's posts by id | **should** 404; today 200 with B's `authorEmail` — `skip`, #957                                | `ownership` |

**Not applicable.** `validation` — no body and no querystring; the only input is a path parameter,
whose failure mode is scenario 3. `round-trip` — a read. `conflict`, `list`, `ratelimit`,
`feature-gate` — the last is pinned once, on the queue.
