---
id: GET /admin/security/login-attempts
auth: admin
feature: n/a
test: test/endpoint/admin/security-observability.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "AC 3's page bound is enforced TWICE and the outer one refuses rather than clamps — the stronger of the two, and worth measuring rather than assuming the usual clamp."
---

# GET /admin/security/login-attempts — the sign-in log

- **Auth:** admin (`security.list` ← `security:manage`) · **Feature:** none
- **Test:** `test/endpoint/admin/security-observability.test.ts`

## Already covered elsewhere

`test/integration/admin-login-attempts.test.ts` (M20 T20.2) proves the log records success,
bad-password and unknown-account outcomes; that the bad-password and unknown-account **responses are
identical**, so the log exists without the sign-in surface becoming an account oracle; and that the
log is exposed to `audit:read` only, paginated and filterable. That is the whole of AC 3's first
clause.

## The bound AC 3 asks for by name, and which layer supplies it

> …and is paginated with a bounded page size.

It is bounded twice, and the outer bound is the stronger one. The **query schema** refuses an
out-of-range `pageSize` with a 400; only a value inside its range ever reaches `resolvePage`, whose
clamp is then the belt to that braces. The shared schema says so in its own description: _"Asking for
more is refused, not clamped."_

That is the better behaviour and S1 asserts it as a pair — 100,000 refused, the maximum accepted and
echoed back. A caller who asked for a hundred thousand rows and received a hundred with a 200 has no
way to know their request was not honoured, and will page through the log believing they have seen
it all.

## A duplication worth naming

This route's query schema restates `maximum: 100` and `default: 20` as literals rather than using
the shared `PAGE_SIZE_MAX` and `PAGE_SIZE_DEFAULT`. They agree today. It is the shape #531 was about
— a rule written in eleven places where every copy was short — and it is recorded here rather than
filed, because the numbers are currently correct and a divergence would be caught by the pagination
contract registry.

A smaller note from writing this: `PAGE_SIZE_MAX` is **defined** in `models/common.schemas.ts` and
imported by `utils/pagination.ts` without being re-exported. Reading it from the latter yields
`undefined`, and a URL built from that produces a 400 that looks exactly like the refusal this
scenario is about. The test imports from the definition and says why.

## Scenarios

| #   | Class                  | Expect                                                                                                                |
| --- | ---------------------- | --------------------------------------------------------------------------------------------------------------------- |
| S1  | validation · ratelimit | 400 then 200 — the page size is refused, not clamped                                                                  |
| S2  | forbidden              | 403 — an admin without the capability                                                                                 |
| S3  | unauth                 | 401 — no cookie                                                                                                       |
| S4  | ownership 🔴           | 403 `security.instance_only` — an operator acting for one organisation (`test/endpoint/admin/security-reach.test.ts`) |
