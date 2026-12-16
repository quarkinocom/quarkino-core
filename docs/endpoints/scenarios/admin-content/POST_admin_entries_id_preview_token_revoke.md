---
id: POST /admin/entries/{id}/preview-token/revoke
auth: admin
feature: "—"
test: test/endpoint/admin/preview-tokens.test.ts
dependsOn:
  - POST /admin/entries/{id}/preview-token
settings: []
i18n: n/a
notes: "Same permission as minting, deliberately — any narrower rule produces the state where a link has leaked and the person who leaked it cannot stop it. Returns the new generation rather than 204, because the useful confirmation is that the number MOVED."
---

# POST /admin/entries/{id}/preview-token/revoke — scenarios

- **Auth:** admin · **Permission:** `content.*.create` · **Feature:** none
- **Depends on:** `POST /admin/entries/{id}/preview-token`
- **Test:** `test/endpoint/admin/preview-tokens.test.ts`

## The same permission as minting, and that is the interesting decision

`content.*.create` gates both, and the route comment gives the argument:

> whoever may hand out a preview link must be able to take it back, and any narrower rule produces
> the state where a link has leaked and the person who leaked it cannot stop it.

It is worth recording because the instinct is the other way — revocation feels destructive, so it
feels like it should need more. Here, needing more would mean the person who made the mistake has to
find somebody else while the link is live.

## Why the response is a number and not a 204

```
POST …/preview-token/revoke   →  200 { "generation": 1 }
POST …/preview-token/revoke   →  200 { "generation": 2 }
```

The controller's comment states the reason: the useful confirmation is that the number **moved**. An
operator who revokes twice should be able to see that both took effect, and a `204` would leave them
unable to distinguish "revoked again" from "nothing happened".

That is also AC3's mechanism. The generation is bumped, not set — so two operators revoking at the
same moment produce 1 and 2 rather than both writing 1, and neither cancels the other out. A
`set-to-a-value` implementation passes a single-caller test and fails this one, which is why the
scenario asserts the two returned numbers rather than only that the link stopped working.

## Revocation is per entry, and that is the reason for a generation at all

Bumping a per-entry counter takes back every outstanding link for that entry and leaves every other
entry's untouched. The alternative — rotating the shared preview secret — would revoke every link in
the instance to take back one, so the scenario mints for two entries, revokes one, and asserts the
other's link still works. Without that second entry the scenario would pass against the
secret-rotating implementation too.

## Revoking an entry nobody has minted for is a success

`200 { generation: 1 }`. There is nothing to refuse: the operation is "make outstanding links
invalid", and an entry with none satisfies that. A 404 would be wrong and a 409 would be
meaningless.

## 🔴 #983's other direction

`revokePreviewTokens(entryId, actorId)` resolves the entry with no organisation predicate, so an
editor in one organisation can bump another's generation and stop every preview link that tenant's
editors have handed to their reviewers. The audit row records the acting editor's id against the
other tenant's entry, so it is detectable afterwards and not preventable at the time.

## Scenarios

| #   | Given / When                                         | Then                                                                                          | Class        |
| --- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------ |
| 1   | An entry with one outstanding link                   | 200 `{ generation: 1 }`                                                                       | `happy`      |
| 2   | 🔴 The outstanding token used afterwards             | refused on the next request, not at its expiry                                                | `round-trip` |
| 3   | 🔴 Revoked twice                                     | `{ generation: 1 }` then `{ generation: 2 }` — bumped, never set                              | `conflict`   |
| 4   | 🔴 A second entry's link, after the first is revoked | still works                                                                                   | `ownership`  |
| 5   | Read back                                            | the persisted `previewTokenVersion`, and an audit row naming the actor and the new generation | `round-trip` |
| 6   | An entry nobody has minted for                       | 200 `{ generation: 1 }` — nothing to refuse                                                   | `happy`      |
| 7   | An id no entry has                                   | 404 `NOT_FOUND`                                                                               | `notfound`   |
| 8   | No cookie, then a garbage token                      | 401 both times                                                                                | `unauth`     |
| 9   | An admin without `content:manage`                    | 403 `FORBIDDEN`                                                                               | `forbidden`  |
| 10  | 🔴 An editor acting in A revokes B's links           | **should** 404; today 200 and B's reviewers are locked out — `skip`, #983                     | `ownership`  |

**Not applicable.** `validation` — no body and no querystring; the only input is the path parameter,
whose failure is scenario 7. `list`, `locale`, `pii`, `ratelimit`, `feature-gate`.
