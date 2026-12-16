---
id: GET /admin/links/short-links/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/short-links.test.ts
dependsOn:
  - POST /admin/links/short-links
settings: []
i18n: n/a
notes: "Narrowed by the link's own organisation (#1006). The 404 message names the resource, which is safe here and would not be on a public route."
---

# GET /admin/links/short-links/{id} — scenarios

- **Auth:** admin · **Permission:** `links.view` (expanded from `content:manage`)
- **Test:** `test/endpoint/admin/short-links.test.ts`

## One row, the same shape the create returned

`getShortLinkWithActor` is `findUnique` plus the actor hydration, and the response schema is the same
`shortLinkResponseSchema` the create and the update use. That matters for one reason: an operator's panel
reads the create's echo and this endpoint's body through the same code path, so a field present in one
and absent in the other would be a bug nobody could see from either endpoint alone. S2 asserts the two
bodies are equal for the same row.

## The 404 says what it is, and that is a decision about audience

`getShortLink` throws `NotFoundError({ messageKey: "short_link.not_found" })`, which resolves to
"That short link does not exist." — a **named** resource, unlike `GET /s/{key}`, whose every refusal is
the application's anonymous 404. The audience is the difference: an operator holding `links.view`
already knows short links exist and is looking at a panel listing them, so naming the resource costs
nothing and saves them guessing whether the id or the route was wrong. On the public follow the same
sentence would be an oracle.

## The organisation boundary is the link's own (#1006)

Any `links.view` holder once read any link by id — including the `targetEntryId` of content in another
tenant, which `POST` deliberately refuses to confirm. The first repair narrowed by the TARGET entry's
organisation, which covered entry links only: a URL link had no organisation anywhere on it. The link
carries `organizationId` now, and the read narrows by it with the `links.view` grant's reach, so S5
(an entry link) and S5b (a URL link, its click series and its QR code) both answer 404 across the
boundary, and 200 to the owner.

## Not applicable

`round-trip` (a read), `conflict`, `list`, `validation` (the only input is the path parameter, and
`minLength: 1` is unreachable — an empty segment does not match the route and falls through to the
application 404), `feature-gate`, `locale`, `ratelimit` (tier `authenticated-read`, derived and
centrally asserted; see the list endpoint's note).

| #   | Given / When                                                       | Then                                                                                           | Class              |
| --- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- | ------------------ |
| S1  | a link to a published entry                                        | 200 with `key`, `targetType`, `targetEntryId`, `isManual`, `clickCount`, `actor`               | happy              |
| S2  | a link to a URL, compared with the create's own body               | 200, and the two bodies are equal field for field — one shape, two endpoints                   | happy              |
| S3  | a link that is disabled and expired                                | 200 with `enabled` false and the expiry — a dead link is still readable, because it is printed | happy · edge       |
| S4  | an id that never existed, then a deleted link's id                 | 404 `NOT_FOUND` in the standard envelope both times, never a 500                               | notfound           |
| S5  | an entry link created in organisation A, read by an operator in B  | 404, as an invented id; PATCH and DELETE likewise; the owner reads it — 200 (#1006)            | ownership          |
| S5b | a URL link from A: the link, its `/clicks` and its `/qr`, from B   | 404 on each, and 200 on each to the owner — the half with no entry to narrow by (#1006)        | ownership          |
| S6  | the body read as raw text                                          | the declared fields only; no `passwordHash`, no `twoFactorSecret`, no full email address       | pii                |
| S7  | an admin lacking `content:manage`, then a customer, then no cookie | 403 `FORBIDDEN`, 403, then 401 `UNAUTHORIZED`                                                  | forbidden · unauth |

## 🔴 S4's second half is the one worth having

An id that never existed and an id that was just deleted must answer identically, and they do — both go
through `findUnique` and the same `NotFoundError`. The half that could break is the deleted one: a soft
delete, or a `SetNull` on the wrong relation, would leave the row readable after the DELETE reported 204. So S4 deletes a real link and re-reads it rather than only trying a made-up id.
