---
id: PATCH /admin/ugc/{id}/moderate
auth: admin
feature: "—"
test: test/endpoint/admin/ugc-moderation.test.ts
dependsOn:
  - GET /admin/ugc/{id}
settings: []
i18n: n/a
notes: "AC1 and AC4, both asserted through the public read and the audit table rather than through the 200. A repeated decision is accepted and audited — the opposite of the case status machine, and deliberate."
---

# PATCH /admin/ugc/{id}/moderate — scenarios

- **Auth:** admin · **Permission:** `ugc.process` · **Feature:** none
- **Depends on:** `GET /admin/ugc/{id}`
- **Test:** `test/endpoint/admin/ugc-moderation.test.ts`

## The 200 says nothing; the storefront does

The bundle's first acceptance criterion asks for the public surface, not the moderation one, and the
reason is visible in the code: `setUgcPostStatus` writes a column, and whether that column is the
one the public read filters on is a separate question the write cannot answer about itself. So the
approve scenario reads `GET /content/{typeKey}/{slug}/comments` before and after, and the reject
scenario reads it again. The predicate they are really testing is
`APPROVED_PUBLIC = { status: "APPROVED", isPrivate: false, deletedAt: null }`.

## A repeated decision is a no-op that still writes history

`REJECTED → REJECTED` answers `200` and records a second audit row reading `from: "REJECTED",
to: "REJECTED"`. Compare `PATCH /admin/cases/{id}/status`, three bundles over, where asking for the
status a case is already in is a `400`. The difference is right in both directions and worth stating
once: a case status is a workflow position and moving to where you already are is a caller error; a
moderation decision is a judgement, and a moderator confirming a rejection after re-reading a post
has done something real. The audit trail is the product of this endpoint, so recording the second
look is the behaviour, not noise.

The notification does not double, because `notify` is called with
`dedupeKey: "ugc-rejected-{id}-{status}"`. The author is told once.

## Three statuses, and PENDING is not one of them

The route's body schema enumerates `APPROVED | REJECTED | SPAM`, so `{"status":"PENDING"}` is a
`400 REQUEST_VALIDATION` with `details.fields.status`. The service repeats the check
(`DECISIONS.has`) and would answer `400 BAD_REQUEST` **without** `details.fields`. Both guards
exist and only the outer one is reachable through the wire — a moderator cannot un-decide a post,
and the second guard is there for the bulk runner, which shares this function and does not go
through the route schema.

Two guards for one rule cannot be told apart by a test that trips only the outer one. The scenario
asserts the shape the wire actually produces and says here that the inner guard is the bulk path's.

## The audit is AC4, and it is the good contrast

```json
{
  "action": "ugc.moderated",
  "actorId": "<the moderator>",
  "targetType": "ugc_post",
  "targetId": "<the post>",
  "metadata": { "from": "PENDING", "to": "APPROVED" }
}
```

Actor, item and decision, all three. Worth naming beside #945, filed two bundles ago, where a case
document's download audit carries `actorId: null` and the row is attributable to nobody. The same
`recordAudit` helper, used properly here.

## Scenarios

| #   | Given / When                                                        | Then                                                                                            | Class          |
| --- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | -------------- |
| 1   | A PENDING comment is approved                                       | 200; the row is `APPROVED` and the post now appears on `GET /content/{type}/{slug}/comments`    | `happy`        |
| 2   | An APPROVED review is rejected                                      | 200; the row is `REJECTED` and the review is gone from the public reviews read                  | `happy`        |
| 3   | Either write, read back                                             | the persisted `status`, and an `ugc.moderated` audit naming the actor, the post and `{from,to}` | `round-trip`   |
| 4   | Body omits `status`                                                 | 400 `REQUEST_VALIDATION`, `details.fields.status` = "This field is required."                   | `validation`   |
| 5   | `{"status":"PENDING"}`                                              | 400 `REQUEST_VALIDATION` enumerating APPROVED, REJECTED, SPAM                                   | `validation`   |
| 6   | `{"status":"APPROVED","note":"…"}` over 500 characters              | 400 `REQUEST_VALIDATION` naming `note`                                                          | `validation`   |
| 7   | An id no post has, and a soft-deleted post                          | 404 both times                                                                                  | `notfound`     |
| 8   | No cookie, then a garbage token                                     | 401 both times                                                                                  | `unauth`       |
| 9   | An admin holding `content:manage` only                              | 403 `FORBIDDEN`                                                                                 | `forbidden`    |
| 10  | A post already REJECTED is rejected again                           | 200, and a second audit row `{from:"REJECTED",to:"REJECTED"}` — deliberate                      | `conflict`     |
| 11  | The response body of any decision                                   | carries no `passwordHash`, `twoFactorSecret`, `recoveryCodes` or token                          | `pii`          |
| 12  | The `comments` feature is disabled, then a pending post is approved | 200 — the backlog stays workable after the surface is switched off                              | `feature-gate` |
| 13  | 🔴 A moderator acting in A rejects one of B's approved posts        | **should** 404; today 200, and B's storefront loses the post — `skip`, #957                     | `ownership`    |

**Not applicable.** `list` — a single write. `locale` — the payload carries no translated text; the
error locale is pinned on the detail read. `ratelimit` — no per-route limiter here.
