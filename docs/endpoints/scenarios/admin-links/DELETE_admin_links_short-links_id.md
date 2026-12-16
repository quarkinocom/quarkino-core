---
id: DELETE /admin/links/short-links/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/short-links.test.ts
dependsOn:
  - POST /admin/links/short-links
settings: []
i18n: n/a
notes: "A hard delete that takes the click history with it. The lifetime total survives only in the audit row."
---

# DELETE /admin/links/short-links/{id} — scenarios

- **Auth:** admin · **Permission:** `links.destroy` (expanded from `content:manage`)
- **Test:** `test/endpoint/admin/short-links.test.ts`

## A hard delete, and what goes with it

`prisma.shortLink.delete` — no soft-delete column, no tombstone. `ShortLinkClickDay` is
`onDelete: Cascade`, so the per-day series goes too, and the lifetime figure survives **only** in the
audit row's metadata (`{ key, clickCount }`). That is the whole reason the audit records the count: the
operator who deletes a link after a campaign has destroyed the measurement of it, and the audit log is
where the number can still be found.

Contrast the deliberate asymmetry one level down: deleting the ENTRY a link points at does **not**
delete the link (`onDelete: SetNull`), because somebody printed that code on a box and needs to see
that it is broken rather than find that it never existed. Deleting the LINK is the operator saying the
code is retired. S5 asserts both directions, because they are one decision and a reader who sees only
one half will assume the other.

## A link is its organisation's to delete (#1006)

This was the sharper half of **#1006**: the row was fetched with no narrowing, so an operator acting in
one organisation took down another tenant's printed short code, and the only trace was an audit row
attributing it to them. `ShortLink` carries an `organizationId` now, and `getShortLink` narrows by it
with the reach of the caller's `links.destroy` grant — so another tenant's link answers the 404 an
invented id gets, and writes no audit row. Only a `links.destroy:all_orgs` grant reaches across.

The KEY stays the instance's: `key @unique` is untouched, which is what the model's old `global_()`
reason ("two tenants cannot each decide where `/s/spring` goes") actually argued for.

## The key is retired, not freed (#1124)

A printed code outlives the link. The delete writes a `ShortLinkKeyClaim` for the key in the same
transaction, so no other organisation can take it and inherit every box and flyer's traffic. The
organisation that retired it may take it back (the printed codes are its own), which spends the
claim. Deleting the organisation leaves the claim with no holder, and then nobody can take it.
The public resolver answers a retired key byte for byte as it answers an unknown one.

## Not applicable

`conflict` (a second delete is a 404, not a 409 — S3), `list`, `validation` (the only input is the path
parameter), `feature-gate`, `locale` (204 has no body), `pii` (204 has no body), `ratelimit` (tier
`authenticated-write`, derived and centrally asserted; see the list endpoint's note).

| #   | Given / When                                                       | Then                                                                                                | Class              |
| --- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | a link with no clicks                                              | 204 with an empty body, and the row is gone                                                         | happy · round-trip |
| S2  | a link followed once, flushed, then deleted                        | 204; the row and its `ShortLinkClickDay` rows are both gone                                         | round-trip         |
| S3  | the same id deleted twice                                          | 204 then 404 `NOT_FOUND` — a delete is not idempotent-by-silence here                               | notfound           |
| S4  | an id that never existed                                           | 404 in the standard envelope, never a 500                                                           | notfound           |
| S5  | the link's target entry is deleted instead                         | the link SURVIVES with `targetEntryId` null, and stops resolving — a broken printed code is visible | round-trip         |
| S6  | a delete, then the audit log                                       | one `ShortLinkDelete` row naming the actor, the key and the lifetime `clickCount`                   | round-trip         |
| S7  | a URL link created in organisation A, deleted by an operator in B  | 404 `NOT_FOUND`, the row stays and no delete is audited; the owner then deletes it — 204 (#1006)    | ownership          |
| S8  | an admin lacking `content:manage`, then a customer, then no cookie | 403 `FORBIDDEN`, 403, then 401 `UNAUTHORIZED`                                                       | forbidden · unauth |
| S9  | a manual key created, then deleted by its organisation             | 204, and a claim names the key and that organisation (#1124)                                        | round-trip         |
| S10 | an operator in another organisation creates the retired key        | 409, byte-identical to the answer a live key gets; no link is written                               | ownership          |
| S11 | the organisation that retired it creates it again                  | 201, the claim is spent; deleted again, it is claimed again                                         | happy · round-trip |
| S12 | `GET /s/{key}` for the retired key                                 | the same status and body as a key that never existed                                                | notfound           |
| S13 | the owning organisation is deleted                                 | its link goes, the claim stays with no holder, and root's create of the key is a 409                | ownership          |

## 🔴 S2 cannot be sabotaged from the service

The cascade is in the schema, not in `deleteShortLink`, so there is no line in the service to break: the
service deletes one row and PostgreSQL removes the children. Breaking it means editing
the Prisma schema (`prisma/schema/`) — forbidden in a worktree — so S2's status is _asserted, sabotage not
attempted_, and it is recorded here rather than left to look like an untested claim. What S2 does catch
is the change that is plausible: a later soft-delete column, which would leave the day rows in place and
redden S2 immediately.
