---
id: POST /admin/links/not-found/{id}/redirect
auth: admin
feature: "—"
test: test/endpoint/admin/redirects.test.ts
dependsOn:
  - GET /admin/links/not-found
  - POST /admin/links/redirects
settings:
  - redirect_allowed_hosts
i18n: n/a
notes: "The action the whole bundle exists for. The source comes from the collected row, and the dismissal rides along — but only when the redirect was actually made."
---

# POST /admin/links/not-found/{id}/redirect — scenarios

- **Auth:** admin · **Permission:** `links.create` (expanded from `content:manage`)
- **Test:** `test/endpoint/admin/redirects.test.ts`

## One action, because two would eventually be one

An operator who creates the redirect and then has to go and dismiss the collected path would eventually
not, and the queue would fill with entries that are already fixed — which is how a queue stops being
read. So the dismissal happens in the same call, and the audit row for it carries `resolvedByRedirect`,
so the two halves are legible afterwards as one act.

## 🔴 The source is NOT client input, and that is the AC

The body has no `sourcePath` — `redirectFromNotFoundBodySchema` declares `target`, `statusCode` and
`note` and closes the object. The source is `collected.path`, which is what `normalisePath` wrote when
the 404 arrived. That is AC10 in one line: the redirect matches the traffic that was actually arriving,
because it is keyed by the same normalisation the collector keyed on.

S6 asserts it through the observable consequence rather than by reading the field: a 404 collected as
`/Foo/` is stored `/foo`, and the redirect built from it catches a later request for `/FOO`. Asserting
`sourcePath === collected.path` would pass just as well against an implementation that had copied the
raw URL into both.

## 🔴 A refusal must NOT dismiss, and there are two kinds of refusal

A path that leaves the queue without being fixed is the worst outcome this endpoint can produce: the
operator believes it is handled, and nothing is redirecting. The dismissal is written after
`createRedirect` returns, so any throw leaves the row alone — but "any throw" covers two quite different
paths and only one of them was reached by the existing suite:

- **422**, the target refused by the allow-list or the evasion corpus.
- **409**, a redirect from that source already exists.

The second is the likelier one in practice — two operators working the same queue — and it arrives from
`createRedirect`'s uniqueness check rather than from validation. S5 asserts the 409 case leaves
`dismissedAt` null, which was confirmed against the running code.

## Not applicable

`list`, `ownership` (redirects are instance-wide: a path belongs to the site's address space, which no
organisation owns a slice of), `feature-gate`, `locale`, `ratelimit` (tier `authenticated-write`,
derived and centrally asserted).

| #   | Given / When                                                       | Then                                                                                                | Class                 |
| --- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- | --------------------- |
| S1  | a collected path, `{ target: "/new" }`                             | 201; the redirect exists with the collected path as its source; the row is dismissed                | happy · round-trip    |
| S2  | the same, then the audit log                                       | the path is gone from the queue and the dismissal is audited — under `targetType: redirect` (#1023) | round-trip            |
| S3  | `{ target: "/new", statusCode: 302, note: "…" }`                   | 201 storing all three — the status code and the note come from the body, the source does not        | happy                 |
| S4  | `{ target: <an evasion from the corpus> }`                         | 422 `VALIDATION_FAILED` on `target`, and the collected path is STILL in the queue                   | validation · security |
| S5  | a collected path a redirect already exists for                     | 409 `CONFLICT`, and the collected path is STILL in the queue                                        | conflict              |
| S6  | a 404 collected as `/Foo/`, a redirect built from it, then `/FOO`  | the later request redirects — the source was normalised by the collector's own function             | round-trip            |
| S7  | `{}` · `{ sourcePath: "/x", target: "/y" }`                        | 400 naming `target` as required · 400 naming `sourcePath` as unknown — the source is not input      | validation            |
| S8  | a not-found id that never existed                                  | 404 `NOT_FOUND`, and no redirect is created                                                         | notfound              |
| S9  | an admin lacking `content:manage`, then a customer, then no cookie | 403 `FORBIDDEN`, 403, then 401 with no `details.fields` whatever the body                           | forbidden · unauth    |
| S10 | one link, the body read as raw text                                | the declared fields only; no `passwordHash`, no `twoFactorSecret`, no full email address            | pii                   |

## 🔴 The dismissal is audited under the wrong target type

**#1023.** `createRedirectFromNotFound` records its dismissal through the redirect service's own local
`audit` helper, and that helper exists to stamp `targetType: Redirect` on redirect writes. So the row
lands as `action: "not_found.dismiss"`, `targetType: "redirect"`, with a **`NotFoundPath` id** under it —
while the sibling `POST /admin/links/not-found/{id}/dismiss` files the same action correctly.

`GET /admin/audit-logs` filters by `targetType`, so this is a visible surface. An auditor asking who took
a path out of the queue misses the main answer, because turning a collected 404 into a redirect is the
primary way a path leaves it. And the `targetId` cannot be followed: it resolves to no redirect.

S2 asserts both halves — the metadata, which is right and ties the two rows together, and the type, which
is not — so the day it is fixed the test says so.

## 🔴 The two halves are not in one transaction

`createRedirectFromNotFound` creates the redirect, then updates the collected row, on the global client.
A failure between them leaves a redirect that works and a queue entry that looks unhandled — the
survivable direction, and the opposite of the one the ACs care about. Recorded rather than filed: making
it atomic is a change to a write path this bundle has no mandate to touch, and the failure it would
prevent is an operator seeing a fixed path in their queue rather than an unfixed path missing from it.
