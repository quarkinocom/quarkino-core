---
id: GET /admin/me
auth: admin
feature: "—"
test: test/endpoint/admin/admin-session-and-self.test.ts
dependsOn:
  - POST /admin/auth/login
settings: []
i18n: n/a
notes: "🔴 The capability list is cross-checked against what the guards actually enforce, over 79 real endpoints."
---

# GET /admin/me — scenarios

- **Auth:** admin, any — no capability required · **Tier:** derived
- **Test:** `test/endpoint/admin/admin-session-and-self.test.ts`

## What it is for

The panel shows and hides its navigation from this payload. So the list is not a description of the
account, it is **a promise about what the server will allow**, and the failure mode is not a crash:
it is a menu item that opens a screen answering 403, or a screen the operator never learns exists.

Since T33.4b it also echoes the organisation the request acted as, because `capabilities` is an
answer **about that context** rather than about the account. A panel that renders the set without
saying where it applies is showing the operator a claim it cannot check.

## 🔴 The cross-check (issue AC 1)

The acceptance criterion is that the list matches what the authorisation layer enforces, and that
**a capability listed but not enforced, or enforced but not listed, is a defect**. Two ways to write
that, and only one of them is worth having.

The cheap way is to compare the payload against `SYSTEM_ROLES`. That compares two declarations, and
if the panel and the guard ever disagree it is because one of them stopped reading that declaration —
which is exactly the case a declaration-to-declaration test cannot see.

So it is written **through real requests**. Every route that needs a permission declares it via
`fastify.requirePermission`, an `onRoute` hook copies it onto the OpenAPI operation as
`x-permission`, and the app can therefore be asked what each endpoint requires. The test signs in,
reads its `capabilities` from this endpoint, expands them exactly as the guard does, predicts grant
or deny for every admin `GET` that declares a permission and takes no path parameter — **79 of
them** — and then calls each one.

The assertion is deliberately asymmetric. A predicted **deny must answer 403**; a predicted
**grant must not answer 403** — it may still 404 or 400 for reasons that have nothing to do with
authorisation, and demanding a 200 would make it fail for the wrong reason the first time a fixture
is missing.

Read from the **live** spec rather than the committed `openapi.json`, because that file is an
artefact and can be stale, and a cross-check against a stale copy passes while the running app
disagrees with it.

### 🔴 Which actor, and why it is not one

Written first against a single super-admin. It passed, and it was **half a test**.

A super-admin holds 37 of the 39 capabilities, so every prediction is _grant_ and the
listed-but-not-enforced half of the criterion is never exercised. Measured, not reasoned: sabotaging
this endpoint to over-claim two capabilities changed nothing against a super-admin, and the same
sabotage is caught immediately against `support`, which holds four.

So the parametrised rows run as **`support` and `editor`**, and each asserts that both halves were
actually reachable for that actor — a row where nothing was predicted deniable proves only the half
it happened to cover, and says so rather than passing.

The super-admin case is kept as its own scenario, because it is the one thing only a super-admin can
prove and it is M67's exact failure: a mis-wired permission there made the margin report answer 403
to **everybody**, super-admin included, and nothing noticed until somebody opened the screen. One
403 for a fully-privileged actor is that defect.

### 🔴 A feature-gated route is in the spec and not mounted

`/admin/wallets/` is registered through `featureGated("wallet", …)`, so with the flag off the route
does not exist and Fastify answers its **own 404 before any guard runs**. Compared against an
authorisation prediction that reads as a defect, and it is not one — it is the feature gate.

Excluded **by measurement**: a path that 404s for a developer 404s for everyone and therefore carries
no authorisation answer at all. A hand-kept exclusion list would have rotted the first time a flag
moved.

## Not applicable

`validation` (no body, no query), `notfound` (no lookup key), `conflict`, `list`, `locale`,
`feature-gate`, `ratelimit` (inherits the admin tier and declares nothing bespoke), `round-trip`
(it is a read).

`forbidden` does not apply in the usual sense either: **any** authenticated admin may read it, by
design, because a panel that cannot ask what it may do cannot render at all. The absence of a
capability gate here is the decision, and S4 asserts it rather than leaving it to be re-derived.

| #   | Given / When                                                           | Then                                                                                               | Class     |
| --- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | --------- |
| S1  | a super-admin session                                                  | 200 with id, email, role, roles, capabilities and the acting organisation                          | happy     |
| S2  | 🔴 `support`, then `editor`, over every mounted permissioned admin GET | every predicted deny answers 403 and no predicted grant does, and both halves are proved reachable | happy     |
| S2b | 🔴 a super-admin, over the same set                                    | refused by nothing — one 403 here is M67's defect                                                  | happy     |
| S3  | 🔴 the payload, scanned whole                                          | no `passwordHash`, no token, no secret — it is the panel's most-fetched payload                    | pii       |
| S4  | an admin holding the fewest capabilities of any role                   | 200, not 403 — reading your own capability set requires no capability                              | happy     |
| S5  | no cookie, then a garbage token                                        | 401 both times                                                                                     | unauth    |
| S6  | a CUSTOMER's valid session cookie                                      | 403 — an ordinary user's cookie is not an admin session                                            | forbidden |
