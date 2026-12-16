---
id: GET /me/profile-completion
auth: user
feature: "—"
test: test/endpoint/dashboard/me-dashboard.test.ts
dependsOn:
  - GET /me/profile
settings: []
i18n: n/a
notes: "🔴 Derived on every read — a stored percentage would drift the first time anything wrote a name."
---

# GET /me/profile-completion — scenarios

- **Auth:** user
- **Depends on:** `GET /me/profile`
- **Test:** `test/endpoint/dashboard/me-dashboard.test.ts`

## 🔴 There is no serialisation net on this whole surface

Every one of the seven responses in `me-dashboard.routes.ts` declares
`{ type: "object", additionalProperties: true }`. Fastify strips **nothing** on any of them, so the
explicit maps in `me-dashboard.service.ts` are the only thing shaping these payloads — which is why
every scoping assertion in this bundle is written over the **whole serialised body**.

## 🔴 AC 4 — the figure is computed, and the test has to be able to tell

A percentage cached on the row would drift the first time anything wrote a name by another path —
an admin edit, an import, a Google sign-in backfilling a first name — and nothing would notice,
because a stale number looks exactly like a fresh one.

So the scenario is a **movement**: read it, write two name fields directly to the row, read it
again, and require the second figure to be larger. That is the only shape that distinguishes
"derived" from "stored", and it deliberately writes through Prisma rather than through
`PATCH /me/profile` — a completion recomputed by the profile endpoint's own handler would pass a
test that went through it.

## The denominator is the fields this person is asked

`computeProfileCompletion` counts the three account columns plus the M35 profile fields this
person is **effectively** asked — presence by role and surface, obligation by `isRequired` or a
role that requires it. Two of that task's subtler rules fall out of that one choice: a field
somebody was never asked cannot make 100% unreachable, and a field they may not read cannot move
the number and become an oracle for its existence.

## 100 has to be reachable

It used to be four hardcoded booleans, one of which was _whether the person had a case_ — so
somebody who had answered every question they were asked was shown 75%, with no way to reach 100
except to start a legal matter. That is a nudge disguised as a measurement, and it was removed in
M58 T58.6. S3 pins the outcome: an account with its names filled reads 100.

| #   | Given / When                                        | Then                                             | Class      |
| --- | --------------------------------------------------- | ------------------------------------------------ | ---------- |
| S1  | 🔴 an empty profile, then two names written (AC 4)  | the figure **moves up** — derived, not stored    | round-trip |
| S2  | any account                                         | the body is exactly `{ percent }`, in 0…100      | happy      |
| S3  | 🔴 a **different** input: an account with its names | **100** — reachable by answering questions alone | happy      |
| S4  | no credentials                                      | 401                                              | unauth     |

**Not applicable:** `validation` (no body, no query), `forbidden`, `notfound`, `conflict`,
`ownership` (the route addresses the caller), `feature-gate`, `locale`, `list`, `pii` (the answer
is one integer), `ratelimit` (app default).
