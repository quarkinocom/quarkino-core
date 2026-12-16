## Summary

The test suite has never been compiled. Vitest transpiles without type-checking, and no `tsconfig`
in the `typecheck` script covered `test/` — so 332 files, the ones every other guarantee in this
repo rests on, were the only part the compiler had never seen.

**271 errors → 0.** `npm run typecheck` now runs `tsconfig.test.json` alongside the build, seed and
scripts configs, and `UNCOVERED` in `test/unit/typecheck-coverage.test.ts` is empty — which is what
closes this, since that guard refuses a stale exception.

## Scope

Three commits, one per stage. Closes #543.

| Stage                  | Errors    | The find                                                  |
| ---------------------- | --------- | --------------------------------------------------------- |
| 1 — the first 14 files | 271 → 108 | one `unknown` parameter was causing 120 of them           |
| 2 — the next 16        | 108 → 51  | a dedupe key that returned a different shape on the retry |
| 3 — the last 45        | 51 → 0    | `test/` joins the gate                                    |

## The seam, not the symptoms

`admin-bulk.test.ts` reported sixteen errors and had one mistake:

```ts
const bulk = (cookie: string, resource: string, body: unknown) =>
  app.inject({ …, payload: body });
```

`payload` accepts a specific union and `unknown` satisfies none of it. Once that argument fails to
check, TypeScript can no longer pick an `inject` overload, so the call's type collapses to the
intersection of all three — `void & Promise<Response> & Chain` — and every `.statusCode` and
`.json()` written against the result fails too.

Nine helpers had that parameter. Typing them `InjectBody` (`= InjectOptions["payload"]`, in the new
`test/helpers/http.ts`) removed **120 of the 271** on its own. An `as any` at each call site would
have silenced every symptom and left the seam — which is why the total looked like hundreds of
independent mistakes rather than a handful of causes.

## The three defects #543 named

**`setRoleCapabilities(roleId, [...])` was called with two of three arguments.** It passed because
`assertKnownCapabilities` throws the 422 it asserts _before_ `resolveActorAuthority(actorId)` is
reached — right by accident, and one reordering away from failing with a TypeError instead of
proving anything. Verified the way the issue asked: with the service's guard removed it now fails
403-≠-422 rather than passing.

**`test/helpers/actors.ts` typed its overrides `Partial<User>`** — the model type Prisma reads back,
not the create-input type they are spread into. They differ where it matters, and the model type
cannot express the nested `roleAssignments` write `adminWithRole` performs at all.

**`worker-isolation.test.ts` read `rows[0].count` unguarded** — in the harness that proves worker
databases are isolated.

## Six defects the compiler found that nobody had listed

**A dedupe key that did not deduplicate.** `createShipmentForOrder` returns whichever of two
branches it took, and they had different shapes: a fresh create came back through `shipmentInclude`
with `items` and `events`; the idempotent replay came from `findShipmentByDedupeKey`, which had no
`include` at all. A retried call — the exact thing a dedupe key exists to make safe — handed back a
strictly poorer object, and any caller reading `.items` got an array once and `undefined` on the
retry.

**A guest could not be a customer.** `TransitionActor`'s customer variant required `userId: string`,
and a guest order has no account behind it. Nothing reads the field — `permitted()` decides a
customer transition from `allowCustomer` alone — so requiring it only made the guest case
unexpressible.

**Seven live references to the `AdminRole` enum #537 deleted.** `admin-rbac.test.ts` still typed its
allow-matrix `Exclude<AdminRole, "SUPER_ADMIN">`. `two-factor-policy.test.ts` passed
`adminRole: "EDITOR"` and asserted a fallback — the field had left `TwoFactorPrincipal`, so the
property was discarded and the assertion proved that an unknown property is ignored. Four dashboard
widget tests built contexts as `{ id, adminRole: null }`, omitting the REQUIRED `capabilities` that
replaced it.

**Ten entries created without a url key.** `content-repositories.test.ts` leaned on the column's
`@default(cuid())`, but both production callers compute one (`buildUrlKey`, with collision
avoidance, frozen at creation so links survive a title edit) — so every entry those tests made had a
shape production never makes.

**A request fired and never awaited.** `expect(list(…) && (await list(…)).json()…)` — the left
operand is a Promise, so it is always truthy and the `&&` decided nothing; it just issued a second
request whose rejection nobody would have seen.

**Mocks declaring no parameters.** The notification provider mocks were `vi.fn(async () => undefined)`
while the real `send(config, message)` takes two, so vitest typed the recorded calls as the empty
tuple `[]` and the assertions reading the message argument were unwriteable. And a job fixture was
missing `locale`, which the delivery payload has carried since M27 T27.11.

## Four signatures that asked for more than they used

`filterNavForCapabilities`, `allowedItemKeys`, `widgetsForAdmin` and the search and bulk registries
all declared `capabilities: Capability[]` and all do exactly `new Set(capabilities)`.
`capabilitiesOfSystemRole` returns `readonly`, so nine call sites could not pass what it produces.
Widened — a parameter that got looser cannot break a caller.

## Verification

`376 files / 2911 tests green at TEST_WORKERS=4` — the same count at every stage and the same as
`main`, which is #543's AC3: a change that silently skips a test would be worse than the error it
removed.

Both halves of the new gate were checked against a deliberate regression: re-introducing one
unguarded index in `admin-users.test.ts` fails `npm run typecheck` with exit 2, and putting `test`
back into `UNCOVERED` fails the stale-exception assertion by name.

**No `any`, no `@ts-expect-error`, no loosened compiler options, in any of the three stages** —
#543's DoD.

## Note for the reviewer

Six files under `src/` are touched, and none is a workaround for a test: the four registry
signatures, the shipment dedupe include, and `TransitionActor`. Each is the production side of a
defect the compiler surfaced.
