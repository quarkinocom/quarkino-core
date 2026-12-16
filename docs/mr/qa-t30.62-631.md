# T30.62 — Saved views

Endpoint QA for lane L7's sixth bundle: the five `/admin/saved-views` routes. Closes #631.

Its own branch, cut from `origin/main`, for the same reason !194 was: one bundle, one closing
reference, well inside the reach `closes-audit` has actually observed executing (#699).

---

## This surface was already well covered

Two integration files carry most of the bundle's acceptance criteria, and both are listed at the top
of the new test file and referenced from the scenario documents rather than re-tested:

- `test/integration/admin-saved-views.test.ts` (M21 T21.4) — the whole visibility matrix (`PRIVATE`
  invisible to another admin, `ALL` visible to any holder of the resource capability, `ROLE` visible
  only to admins sharing the owner's role), owner-only mutation with the 403/404 split, the
  duplicate-name 409, the oversized-query 400, team and private defaults independent and single per
  audience, and the cascade on owner delete. That is AC 1, AC 2 and AC 3.
- `test/integration/saved-view-ownership.test.ts` — what erasure does to a shared view whose author
  is gone (#689).

What was left is AC 4, the round-trips, and two places where the code and its own comments disagree.

## Defects filed — two

| Issue | Priority | What                                                                                                                                                |
| ----- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| #940  | medium   | Three of the five endpoints skip the resource capability check that `assertResourceAllowed`'s own comment says callers use "before any read/write". |
| #941  | low      | The saved-view query cap is named in bytes and enforced in UTF-16 code units.                                                                       |

### #940 — the read side is closed and the write side is open

Measured with an admin holding `media:manage` and not `orders:manage`, owning an `ALL`-scoped view
on `orders` — the state a revoked capability leaves behind:

| request                                  | result  |
| ---------------------------------------- | ------- |
| `GET /admin/saved-views?resource=orders` | **403** |
| `POST /admin/saved-views` for `orders`   | **403** |
| `PATCH /admin/saved-views/{id}`          | **200** |
| `POST /admin/saved-views/{id}/default`   | **200** |
| `DELETE /admin/saved-views/{id}`         | **204** |

The third row is the one that matters. `setDefaultView` clears the whole audience for an `ALL` view
— `{ resource, scope: "ALL" }`, regardless of owner — so an admin who cannot open the orders screen,
cannot list its views and cannot create one still changes **what every admin who can see it gets by
default**. Measured: a colleague's team default went from `true` to `false` without the colleague
acting.

Not a data leak: nothing is read that could not already be read. It is an integrity gap against
other admins' screens, and the gate's own comment claims it is closed.

Every scenario for this asserts the **403 on the read path first**, so none of them can be misread
as "this admin has no restrictions".

### #941 — a cap whose ceiling depends on the caller's alphabet

`MAX_QUERY_BYTES` is 8192 and the check is `JSON.stringify(query).length`, which counts UTF-16 code
units. Measured: 5,000 Persian characters serialise to 5,008 units and 10,008 UTF-8 bytes, and are
accepted — stored at roughly 10 KB against a cap named 8 KB.

Filed at low, for two reasons rather than the size of the number. This instance's primary content
language is Persian, so the non-ASCII case is the normal one here. And `savedViewSchema`'s `query`
is an unconstrained `{}`, so there is no serialisation net downstream and this check is the only
bound on what is stored and echoed back.

## AC 4 is answered by the architecture, and the scenario says which part

> A view whose filter references a resource the caller cannot see is rejected or filtered per
> contract rather than becoming a data-leak side channel.

It cannot become one, structurally rather than defensively: **`query` is opaque.** The service
stores it, caps its size and returns it, and never interprets it. The panel replays it against the
resource's own list endpoint, which applies the caller's own authorisation — so a filter naming
something the caller cannot see produces that endpoint's own refusal, from the code that owns the
rule.

So the property asserted is that the blob is **carried, not filtered**: a nested object with an
operator, an array and a date bound goes in and comes back identical. A service that started
interpreting the query is the change that would make AC 4 a real question, and that scenario is what
would notice.

## Sabotage — five, each predicted before the run

Each anchor asserted unique, each restored with `git checkout -- <explicit path>`. All five landed
exactly on their predictions.

| #   | Sabotage                                                       | Predicted and measured          |
| --- | -------------------------------------------------------------- | ------------------------------- |
| 1   | apply the #940 **fix** — the three mutators check the resource | PATCH S2, DELETE S2, default S3 |
| 2   | apply the #941 **fix** — the cap counts UTF-8 bytes            | POST S2                         |
| 3   | a stranger's `PRIVATE` view answers 403 instead of 404         | PATCH S3, DELETE S3, default S4 |
| 4   | `setDefaultView` updates its own row instead of its siblings   | default S1, default S3          |
| 5   | the name is no longer trimmed on create                        | POST S1                         |

Sabotages 1 and 2 are inverted on purpose: four scenarios document the two defects, so they have to
respond to the repair. Sabotage 3 is the interesting one for a different reason — the 404/403
asymmetry is the whole privacy property of a private view, and it turns out to be carried in three
places, one per mutating endpoint, so an edit to one would not lose it.

## Verification

- `npm run typecheck` — clean, exit 0.
- `npx vitest run test/endpoint/admin` — **57 files, 922 passed, 0 skipped**.
- `npx vitest run test/endpoint/_meta/` — **21 files, 146 passed**.
- `perf: pending` — not benchmarked, per the round's split.

Nothing is skipped. Both defects are asserted as they behave today, so the repair reddens the
scenarios that document them.

**No product source was changed by this bundle.**
