---
id: POST /admin/links/redirects
auth: admin
feature: "—"
test: test/endpoint/admin/redirects.test.ts
dependsOn:
  - GET /admin/links/redirects
settings:
  - redirect_allowed_hosts
i18n: n/a
notes: "The open-redirect surface. The allow-list is a SETTING, not a field on this form — extending it is the actual lever and belongs to a different permission."
---

# POST /admin/links/redirects — scenarios

- **Auth:** admin · **Permission:** `links.create` (expanded from `content:manage`)
- **Test:** `test/endpoint/admin/redirects.test.ts`

## The highest-risk endpoint in the milestone, and the reason is one sentence

An unconstrained redirect manager IS an open redirector. Everything below follows from refusing to be
one.

**The corpus is driven through the ROUTE, not through the validator.** A validator nothing calls does
nothing, and the M47 work made exactly that mistake possible by putting validation in the service rather
than in the route file — deliberately, because the automatic paths in T47.1c do not pass through a
route. The consequence is that a route-level test is the only thing that proves the service is actually
on the path the operator uses.

**The allow-list is a setting, not a field on this form.** Extending it is the real lever — anyone who
can add a host can point a redirect anywhere — so it lives with settings administration and not with the
person who edits pages. S5 asserts the pair that makes this meaningful: the same external host is
refused, then accepted once the setting names it, then refused again once it does not. One direction
alone would be satisfied by a check that never ran.

## 🔴 `statusCode` is constrained three times, and that is not redundancy

- **The schema** (`enum: [301, 302]`) gives the operator a 400 naming the field.
- **The service** (`checkStatusCode`) is what the automatic paths go through, which never see the schema.
- **A database CHECK** is what an out-of-band write meets.

The rule being protected is specific: a 307 or 308 preserves the request METHOD, so a redirect invented
at that status turns every POST to the old path into a POST to the new one. S6 and S7 assert two of the
three layers separately, because a test that only sent a 307 through the route would be green against a
service that had lost its own check.

## Three refusals that are easy to confuse

| Input                                                              | Answer                    |
| ------------------------------------------------------------------ | ------------------------- |
| a source that is not a path (`https://…`, empty after normalising) | 422 `sourcePath`          |
| a target off the allow-list, or any evasion shape                  | 422 `target`              |
| a source another redirect already holds                            | 409                       |
| a redirect pointing at its own source                              | 409 `redirect.would_loop` |
| a ring closed through other rows (A→B, B→C, then C→A)              | 409 `redirect.would_loop` |

The last is the one worth naming: no single write creates it, so every write walks FORWARD from its
proposed target and refuses if it arrives back at its own source. The walk is bounded by the same depth
resolution uses — a ring that already exists would otherwise make the validation itself the infinite
loop.

## The source is normalised by the collector's own function

`checkSource` calls `normalisePath`, which strips the query and fragment, collapses repeated slashes,
drops the trailing slash, decodes once and lower-cases. So `/OLD/` and `/old` are the same source, and
S9 asserts that through the 409 rather than by comparing strings: a duplicate that arrives in a
different case must be REFUSED, which is only true if both went through the same function.

## Not applicable

`list`, `notfound` (no identifier in the route), `ownership` (instance-wide), `feature-gate`, `locale`,
`ratelimit` (tier `authenticated-write`, derived and centrally asserted).

| #   | Given / When                                                       | Then                                                                                   | Class                 |
| --- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------- | --------------------- |
| S1  | `{ sourcePath: "/old", target: "/new" }`                           | 201; `statusCode` 301 and `matchKind` exact by default; the row persisted as sent      | happy · round-trip    |
| S2  | `{ …, statusCode: 302, enabled: false, note: "…", sortOrder: 5 }`  | 201 storing all four — a second happy path with different values, not one golden case  | happy · round-trip    |
| S3  | every entry in the evasion corpus, through the route               | refused every time, and no row is created                                              | validation · security |
| S4  | the corpus again with an allow-list configured                     | still refused — an allow-list widens hosts, never shapes                               | validation · security |
| S5  | an external host off the list, then on it, then off again          | 422, 201, 422 — and the allow-listing decision is in the audit log                     | validation · security |
| S6  | `{ statusCode: 307 }` through the route                            | 400 `REQUEST_VALIDATION` naming `statusCode` — the schema layer                        | validation            |
| S7  | 307 through the service, bypassing the schema                      | 422 `VALIDATION_FAILED` — the layer the automatic paths meet                           | validation            |
| S8  | `{ sourcePath: "https://evil.example/x" }` · `{}` · `{ nope: 1 }`  | 422 `sourcePath` · 400 required · 400 unknown key                                      | validation            |
| S9  | `/old` created, then `/OLD/` created                               | 409 `CONFLICT` — both normalise to the same source                                     | conflict              |
| S10 | a redirect pointing at its own source                              | 409 `redirect.would_loop`                                                              | conflict              |
| S11 | `/a → /b` and `/b → /c` exist, then `/c → /a`                      | 409 — the ring no single write created                                                 | conflict              |
| S12 | a create, then the audit log                                       | one `redirect.create` row naming the actor, the source, the target kind and the status | round-trip            |
| S13 | an admin lacking `content:manage`, then a customer, then no cookie | 403 `FORBIDDEN`, 403, then 401 with no `details.fields` whatever the body              | forbidden · unauth    |
| S14 | the created body read as raw text                                  | the declared fields only; no `passwordHash`, no `twoFactorSecret`, no full address     | pii                   |

## 🔴 S4 is the scenario that looks redundant and is not

S3 refuses the corpus with no allow-list configured. A check that simply refused every external host
would pass it. S4 configures an allow-list and drives the same corpus again: the protocol-relative,
backslash, userinfo and tab-newline shapes must STILL be refused, because an allow-list widens which
HOSTS are acceptable and never which SHAPES are. Together they separate "the host was not allowed" from
"the string was never a host in the first place", which are the two halves of the open-redirect problem
and are usually implemented by one check that does only the first.
