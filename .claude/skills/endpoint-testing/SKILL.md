---
name: endpoint-testing
description: The per-endpoint QA discipline for this backend — scenario enumeration by status class, round-trip verification, the foldered test layout, and the dependency graph. Use when adding or changing any endpoint, and as the unit of work for the M30 endpoint-QA program. Extends the `testing` skill.
---

# Endpoint Testing

Every endpoint is a **unit of work**: enumerate scenarios → write foldered tests → run → verify round-trips → record in the matrix. New features add endpoint tests too — this is not optional, and not a one-off M30 activity.

## Where tests live

- **`test/endpoint/<area>/<id>.test.ts`** — the per-endpoint QA suite, one file per endpoint (an endpoint with many cases still = one file). Kept **separate** from `test/integration/*` (feature flows) so coverage is legible per endpoint.
- Drive routes via Fastify `app.inject()` (no real network); reuse `test/helpers` for app boot + DB reset; use a factory for common actors/fixtures rather than re-seeding by hand.

## The kit — use it, don't re-derive it (M30 T30.6)

`test/helpers/` carries the shared contract. A bundle that hand-rolls these is
both slower to write and quietly inconsistent with the other fifty-six.

| Helper | What it gives you |
|---|---|
| `actors.ts` | `asGuest()` · `asUser(app)` · `asAdmin(app, caps)` · `asDeveloper(app)` · `asAdminWithout(app, cap)`. Each returns `{ cookie, id, email, user }`, so an **ownership** scenario is two calls and a comparison. `asAdmin` resolves the **least-privileged** role granting the capabilities — if every admin actor were a SUPER_ADMIN no `forbidden` scenario could ever fail. |
| `round-trip.ts` | `expectPersisted(model, where, match)` · `expectGone` · `expectSoftDeleted` · `expectRowCount`. Failures name the model, the `where`, and each differing field with both values — a round-trip failure should say what the handler did wrong. |
| `contract.ts` | `expectError(res, status, code)` asserts the envelope **and** that the code is in the `ERROR_CODES` registry · `expectValidationError(res, field)` · `expectNoPii(body)` walks every depth. |
| `crud.ts` | `describeCrud(() => app, spec)` generates the generic classes as **named, individually reported** tests. Each block is opt-out. Add only the scenarios genuinely specific to your resource. |
| `queue-mocks.ts` | `makeQueueMocks()` covers every export of the queue module. **Never** use it when the queue is the thing under test — see below. |

⚠️ **Mocking the queue is how BUG-NOTIFY-01 survived a green suite.** Every notification enqueue in the system was rejected by BullMQ for months because 193 files mocked the queue and nothing put its real validation in the loop. If your endpoint's contract includes "it enqueues", prove it against a real queue as `test/integration/notify-real-queue.test.ts` does.

## The conventions are enforced, not reviewed

`test/endpoint/_meta/conventions.test.ts` fails the suite when a test file names an endpoint that is not in the inventory, or when a **write**-endpoint file never references `prisma` or a round-trip helper. It proves it can fail against deliberately-broken fixtures in `__fixtures__/`. You cannot ship a write endpoint whose test only checks the status code.

## 🔴 Before you write anything: audit what already exists

**A bundle issue's "Current state" line is generated, and T30.8's was wrong.** It said all eight
endpoints had no scenario document and no endpoint test. Two of its five acceptance criteria were
**already covered** — one of them by a test asserting exactly the sharp half ("refuses a password one
character short of what it publishes").

Grep for the path before assuming a gap, and when coverage exists, **reference it from the scenario
document rather than duplicating it**. Two tests of one rule disagree the day the rule changes.

## Run `test/endpoint/_meta/` after ANY schema change, before the gate

🔴 The registries live in a directory your bundle's own `vitest run <file>` never touches, so a
bundle can be 46-for-46 green on its own tests and red on the gate twenty minutes later. Three have
now fired this way. It costs eight seconds:

```bash
npx vitest run test/endpoint/_meta/
```

**`list-pagination-contract.test.ts`** is the one a new response schema trips: any schema with a
top-level array must carry `total`/`page`/`pageSize`, or name itself in `EXEMPT` **with the reason**
— an exemption without one is indistinguishable from an oversight. Two legitimate exemptions from
T30.43: a warning attached to a write (`overSubscribed`, bounded by the method's window and usually
absent) and a calendar whose length IS the configuration (`days`, bounded by `maxAdvanceDays`).
Neither is a list view; both had to say so.

## The file naming and describe-title conventions are machine-read

Two more `_meta` registries will fail your bundle for shapes that look like style:

- **`conventions.test.ts`** reads a file's endpoints from its `describe` titles and splits on an
  **em dash**. The title must be `METHOD /path — free text`. `"GET / and GET /health — liveness"`
  slugs to `get_and_get_health`, which is not an endpoint; `"GET /x (T30.8)"` has no dash at all, so
  the suffix becomes part of the slug. **One describe per endpoint**, hoisting the shared `app` to
  module scope if two of them need it.
- **`test-doubles.test.ts`** treats any test file containing the string `createRedisConnection` as a
  hand-rolled Redis double, **including when it appears only in prose**. Use `makeRedisDouble()`, or
  declare the file in `DECLARED_PARTIAL_DOUBLES` with the reason. T30.8's readiness test is the
  legitimate exception — a REAL client aimed at a closed port, where substituting the double would
  restore the mock that hid #760.

## 🔴 Prove the sabotage happened before believing it

Breaking the code and watching the guard fail is this repo's core discipline, and it has a failure
mode of its own: **a string-replacement sabotage can silently replace nothing.** Prettier reflows
lines, so an anchor copied from the editor may not exist on disk. T30.8 hit this and read the result
as "the test does not catch this" — which would have meant weakening a test that was already correct.

`assert old in s` before writing, or diff the file, or break it somewhere the compiler will notice.

🔴 **Presence is not enough — assert the anchor is UNIQUE.** T30.95's append guard
(`if (!channel || kindForType(channel.type) !== channelKind)`) appears **twice** in one service, so
`assert old in s` passed and `replace(old, new, 1)` patched the other function. The run then
reported the scenario passing, which reads exactly like "the test does not catch this" and would
have cost a correct test. Both halves in one line:

```python
assert old in s and s.count(old) == 1, f"anchor appears {s.count(old)} times"
```

🔴 **Uniqueness is not enough either — it does not protect against patching one WRONG place.**
The assertion above stops you patching two call sites at once. It says nothing about whether the
site you patched is the one the route reaches. T30.31 dropped `status: "PUBLISHED"` from a WHERE
clause in `entry.repository.ts`; the string was genuinely unique in the file, the assertion passed,
the patch applied — and the suite stayed green. The clause belonged to `findPublishedEntryBySlug`,
and the route calls `findEntryBySlug(..., { publishedOnly: true })`, a different function with its
own predicate. Sabotaging that one turned **seven** scenarios red.

The symptom of a wrong-place sabotage is identical to the symptom of a weak test, and that is how a
correct test gets rewritten into a weaker one. **Follow the call chain from the route to the query
before believing a green sabotage** — a green result is a claim about your instrument first and
about the code second.

## 🔴 Strip comments in any guard that reads source

Three guards in one bundle matched their own or a neighbour's explanation: a check for
`maxRetriesPerRequest: null` matched the JSDoc arguing for it, and a check that `/health` touches no
dependency matched "Postgres + Redis" inside the JSDoc introducing the *readiness* probe below it.

```ts
const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
```

`spend-basis.test.ts` has done this from the start and says why: a rule answered by rewording a
comment is a rule that gets deleted rather than obeyed.

## 🔴 A unique column in a fixture double reads as a product refusal

`PaymentTransaction.providerRef` is `@unique`. A payment-provider double that returns one constant
intent id therefore makes the **second** payment in any test fail on a constraint violation — a 500
that reads exactly like "you cannot start two top-ups", which is a plausible product rule and is not
one. It cost a bundle a false positive before it was diagnosed.

Any test that starts two payments needs **distinct provider refs**. The general form is worth
carrying past this one column: a double returning a constant for a field the schema declares unique
turns the second call into a database error, and a database error surfacing through an endpoint
looks like a domain refusal.

## The gate's typecheck is FOUR tsconfigs

`npm run typecheck` runs `build`, `seed`, `scripts` **and `test`** — and `tsconfig.test.json` is the
strict one. `npx tsc -p tsconfig.build.json --noEmit` being green means nothing about the gate. In
particular it does not check strict index access, so `list[0].key` after an
`expect(list.length).toBeGreaterThan(0)` compiles for you and fails the gate.

## Scenario enumeration (mandatory, before writing tests)

For each endpoint, write the scenario list first (as `describe/it` titles), covering **every** applicable class:

- **Success:** 200/201 happy paths, with *different* parameters and payloads (not one golden case).
- **Client errors:** 400 (malformed / `REQUEST_VALIDATION` with `details.fields`), 401 (no/invalid auth), 403 (wrong role / capability / ownership), 404, 409 (conflict), 410, 422 (domain `VALIDATION_FAILED`), 429 (rate-limit).
- **Edge/boundary:** empty, max length, pagination bounds, unicode/RTL, missing optionals, duplicate submits (idempotency).
- **Security:** every protected endpoint asserts 401 without auth AND 403 with the wrong role/capability; ownership-scoped endpoints assert one user can't touch another's data; no enumeration oracle (e.g. SPAM masked, generic auth failures).

Since **#78** the guards run in `onRequest`, ahead of schema validation, so a protected endpoint answers **401 to an anonymous caller whatever the body** — including a missing or malformed one. Write the `unauth` scenario that way and assert the body carries **no** `details.fields`; a 400 there is the regression.

## Round-trip verification (the point)

A `2xx` is not proof. Assert the effect actually happened, end-to-end:

- **write → read-back:** after a create/update, GET it and assert the persisted values (incl. nested fields), not just the write's echo.
- **schedule → appears at T:** a future-dated publish is absent now and present (in list / search / public read) at/after its time.
- **delete → gone / correct kind:** confirm soft-delete (row present, hidden from public reads) vs hard-delete (row gone) — whichever the contract promises.
- **state transitions:** after an approve/reject/assign, the entity reflects it in every surface that should change (list, detail, aggregate, notification).

## Dependency graph

- Record each endpoint's prerequisites in `docs/endpoints/endpoints.graph.yaml` (`dependsOn: [ids]`, `settings: [keys]`). Example: `auth.verify-otp` depends on `auth.request-otp`; `2fa.*` depends on a login; most `/me/*` depend on a session; a moderated read depends on an approve.
- The graph drives test setup order and impact analysis ("touch login → these endpoints' tests re-run"), and renders a Mermaid diagram.

## The matrix

Fill the endpoint's row in `docs/endpoints/INVENTORY.md`: scenarios count, test file, status checkboxes (scenarios / tests / green / round-trip), measured p95, target, and perf status. See the `performance-budget` skill for the numbers.

## The journey and the screen

The tests say what the endpoint does; the journey in `docs/journeys/` says what happens around the
call, and the screen in `docs/admin-panel/` says where an operator meets it. A new endpoint, or one
whose shape or meaning changes (a refusal, a side effect, an order, a time, a setting it reads),
updates in the same pull request:

- `docs/journeys/manifest.json` (the folder it belongs to) and the journey that tells it: the step,
  the **If, and else** row, what else changes, and the row of "Operations told here", linking the
  scenario document;
- for an `/admin` operation, its screen in `docs/admin-panel/screens.json` and the prose in
  `screens.md`;
- a note in `docs/api-versioning.md`: a `###` section with a row per operation saying what it now
  does or refuses, also for a change of meaning that `spec:diff` cannot see;
- a finding the change fixes: the journey that names it says it is fixed, or drops it.

`npm run journeys:check` and `npm run gen:admin-panel:check` fail an operation told nowhere or on no
screen. Neither sees a change of meaning: a journey that tells yesterday's refusal passes both. Read
the journey of every operation you changed.

## Green gate

Endpoint tests run in the same suite. A change isn't done until its endpoint file is green, the round-trips are asserted, the matrix row is updated, its journey and screen tell what it now does, and the `definition-of-done` gate passes.
