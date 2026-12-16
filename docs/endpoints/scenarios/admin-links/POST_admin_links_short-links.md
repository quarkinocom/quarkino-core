---
id: POST /admin/links/short-links
auth: admin
feature: "—"
test: test/endpoint/admin/short-links.test.ts
dependsOn:
  - GET /admin/links/short-links
settings:
  - redirect_allowed_hosts
  - storefront_url
i18n: n/a
notes: "Two refusal codes, and the difference is the point: 400 for a shape the schema knows, 422 for the entropy and allow-list rules the service owns."
---

# POST /admin/links/short-links — scenarios

- **Auth:** admin · **Permission:** `links.create` (expanded from `content:manage`)
- **Test:** `test/endpoint/admin/short-links.test.ts`

## The endpoint's one real decision is how long the key is

Omit the key and the length is chosen for you: 7 characters (35 bits) for a target the public can
already reach, 26 (130 bits) for anything else. `short-link-key.ts` argues the asymmetry — the same
mechanism in front of a draft is "a directory of everything the business is about to announce" — and
T47.2a AC1 is that argument. An operator may CHOOSE a key only for a public target, so the rule is not
one form field away from being switched off by somebody who does not know that is what they are doing.

`visibilityOf` decides from the entry's status, and it fails towards the LONGER key: an entry whose
status could not be read is treated as private, because seven extra characters cost nothing and the
other direction is the leak.

## 🔴 Two refusal codes, and a test that conflates them proves nothing

Both are in the route's `response` map, and which one you get says which layer refused:

- **400 `REQUEST_VALIDATION`** — the body's shape. `additionalProperties: false`, so an unknown
  property is refused rather than ignored; `key` bounded 3…64; `targetUrl` at 2048; `expiresAt` as
  `date-time`.
- **422 `VALIDATION_FAILED`** with `details.fields` — the rules the service owns: the allow-list
  verdict, the reserved list, the key charset, and the refusal to hand-pick a key for a private target.

Two consequences worth writing down because neither is visible from the schema:

`parseExpiry`'s own `short_link.bad_expiry` is **unreachable through HTTP**. `ajv-formats` is registered
and validates `date-time`, so a malformed instant is a 400 before the service sees it. Sabotaging
`parseExpiry` reddens nothing, which is the answer to "why is there no scenario for it".

The key-length guard is reachable, but only sideways. The schema enforces 3…64 on the raw string and
the service checks the **trimmed** one, so `{ key: "   " }` passes the schema and is refused 422 by
`resolveKey` — the same shape a whitespace-only glossary term has. S7 is that scenario, and it exists
because it is the only input that reaches the service's own length check.

## The allow-list is the redirect's allow-list

A short link is a redirect with another name and the same abuse profile, so `resolveTarget` calls
`validateRedirectTarget` against `allowedRedirectHosts` — the same function, the same setting, and the
existing suite drives the **same** evasion corpus (`OPEN_REDIRECT_EVASIONS`). If a short link needed a
corpus of its own, the constraint had been implemented twice, and the second copy is the one that rots.

## Not applicable

`list`, `notfound` (no identifier in the route — an entry id that does not exist is a 422 on a field,
not a 404 on the resource), `feature-gate`, `locale`, `ratelimit` at the endpoint level (tier
`authenticated-write`, derived and centrally asserted; see the list endpoint's note).

| #   | Given / When                                                                 | Then                                                                                                | Class                 |
| --- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | --------------------- |
| S1  | `{ targetType: "ENTRY", targetEntryId: <published> }`                        | 201; a 7-character key; `isManual` false                                                            | happy                 |
| S2  | `{ targetType: "URL", targetUrl: "/promo", note: "…", expiresAt: <future> }` | 201; the note and the expiry persisted as sent                                                      | happy                 |
| S3  | `{ targetType: "ENTRY", targetEntryId: <draft> }`                            | 201 with a 26-character key — the entropy follows the target, not the caller                        | happy · security      |
| S4  | the create from S1, then the row read back                                   | `key`, `targetType`, `targetEntryId`, `createdById` and `clickCount` 0 all persisted; one audit row | round-trip            |
| S5  | `{ key: "spring", targetEntryId: <draft> }`                                  | 422 naming `key` — a hand-picked key for a non-public target                                        | validation · security |
| S6  | `{ key: "admin" }` · `{ key: "Spring!" }` · `{ key: "ab" }`                  | 422 reserved · 422 charset · 400 `minLength` — the reserved list asserted against the real router   | validation            |
| S7  | `{ key: "   " }` — whitespace only, three characters                         | 400 is impossible (the schema counts the spaces); 422 from the service's TRIMMED check              | validation            |
| S8  | every entry in `OPEN_REDIRECT_EVASIONS`                                      | 422 on `targetUrl` for each, through the redirect validator and the redirect allow-list             | validation · security |
| S9  | `{}` · `{ targetType: "ENTRY" }` · `{ nope: 1 }`                             | 422 `targetUrl`/`targetEntryId` required · 422 · 400 `nope` unknown                                 | validation            |
| S10 | a key another link already holds                                             | 409 `CONFLICT` — and the duplicate is not created                                                   | conflict              |
| S11 | the same body posted twice with no key                                       | 201 twice with two different keys: a create is not idempotent, and this one deliberately mints      | conflict · edge       |
| S12 | an entry belonging to another organisation                                   | 422 `targetEntryId: "That content does not exist."` — never a 403, which would confirm it exists    | ownership             |
| S13 | an admin lacking `content:manage`, then a customer, then no cookie           | 403 `FORBIDDEN`, 403, then 401 with no `details.fields` whatever the body                           | forbidden · unauth    |
| S14 | one link, the body read as raw text                                          | the declared fields only; no `passwordHash`, no `twoFactorSecret`, no full email address            | pii                   |

## 🔴 S12's sabotage must be read carefully

Dropping `whereForOrg` from `resolveTarget` turns S12's 422 into a 201 — the guard works. But the
scenario's VALUE is the code it refuses with, and that half cannot be sabotaged at all: there is no
branch anywhere that returns 403 for a foreign entry, so "it is a 422 and not a 403" is a statement
about a path that does not exist. It is still worth asserting, because the day somebody adds a
`ForbiddenError` there in the name of a clearer message, S12 is what says no.

## The link belongs to the organisation it was made in; the key to the instance (#1006)

The create stamps the acting organisation on the row, and every other verb narrows by it — so the
boundary S12 draws is now the boundary of the row, not only of the target. The entry lookup is narrowed
to that same organisation even for a caller whose grant reaches every organisation: a link in A naming
B's entry would hand B's entry id to every operator in A. A supervisor linking B's content acts in B.

The KEY is checked against the whole instance, which is the part of the model's old `global_()` reason
that was right — `/s/spring` can go to one place. S10's 409 therefore also fires for a key another
organisation holds. It discloses nothing a guest could not learn by following `/s/spring`: a manual key
is refused for a non-public target (S5), so every key a person can choose is already public.
