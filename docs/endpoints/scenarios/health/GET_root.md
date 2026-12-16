---
id: GET /
auth: public
feature: "—"
test: test/endpoint/health/liveness.test.ts
dependsOn: []
settings:
  - DOCS_ENABLED
i18n: n/a
notes: "Tier 0. No input, no state, no dependency — the risk is entirely in what it SAYS."
---

# GET / — scenarios

- **Tier:** 0 (infrastructure)
- **Auth:** public
- **Depends on:** nothing. This is the root of the dependency graph.
- **Settings:** `DOCS_ENABLED` decides whether `docs` is a path or `null`.
- **Test:** `test/endpoint/health/liveness.test.ts`

## What it is for, and therefore what can go wrong

Hitting the base URL used to 404, which reads like the whole service is down to anybody eyeballing
it. So this is a courtesy banner — and a courtesy that names an internal is a disclosure. It is
unauthenticated, always answered, and the first thing an operator, a scanner and an attacker all see.

Most scenario classes do not apply: there is no body to validate, no id to 404, no actor to confuse,
nothing to write. The classes that DO apply are `happy` and the security one nobody wrote down.

| #   | Given / When              | Then                                                            | Class     |
| --- | ------------------------- | --------------------------------------------------------------- | --------- |
| S1  | a guest requests `/`      | 200 with `name` and `status: "ok"` — never a 404                | happy 200 |
| S4  | any caller reads the body | no `fastify`, `postgres`, `redis`, `secret`, no `x.y.z` version | pii/leak  |
| S5  | `/health/nothing-here`    | 404 in the standard error envelope, not Fastify's default       | notfound  |

**Not applicable:** `validation` (no input) · `unauth`/`forbidden` (public by design) ·
`round-trip` (no write) · `conflict` · `ownership` · `list` · `ratelimit` (not rate-limited —
recorded here because "no limit" on an unauthenticated endpoint is a decision, not an oversight:
it does no work and touches nothing).

**Perf:** benchable, tier 0 — `good: 30ms`, `great: 15ms`.
