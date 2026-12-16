# T30.60 — Notification events, routing & templates

Endpoint QA for lane L7's fifth bundle: the five `/admin/notifications/events` routes and the five
`/admin/notifications/events/{key}/templates/{channelKind}` routes. Closes #629.

**Its own branch, deliberately.** T30.53–T30.55 and T30.59 share !157, which now carries four
closing references — and `closes-audit check` reports four as the longest list observed executing
whole on this instance (#699). A fifth would be past the known-safe reach for the sake of tidiness.
This branch cuts from `origin/main` rather than from !157, so the two merge in either order.

---

## This surface was already well covered, and that shaped the whole bundle

Two M11 integration files prove most of what this bundle's acceptance criteria ask for. Rather than
write a second test of each rule, both are listed at the top of the new files and referenced from
the scenario documents:

- `test/integration/admin-notification-events.test.ts` — the grouped shape and its localised labels,
  the locale fallback, the event toggle making `notify()` a no-op, binding a channel, the unknown
  event and the audience with no route, the test send reaching the acting admin, and 401/403.
- `test/integration/admin-notification-templates.test.ts` — an undeclared variable refused on save
  and on preview, tag sanitisation, reset, preview without execution, an unresolved placeholder
  NAMED rather than rendered, preview for an event never saved, and the template test send's whole
  security surface under `#343`: it refuses a caller-supplied destination, sends only to the
  operator's verified address, refuses an unverified one, and records a send that did not go out.

`test/endpoint/admin/notification-route-ordering.test.ts` covers the three multi-step routing
endpoints, which are not in this bundle.

What was left is where both defects were.

## Defects filed — two, plus a third site of an existing one

| Issue | Priority | What                                                                                                                                                                     |
| ----- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| #931  | medium   | The event test send fires through a disabled event **and** a disabled route, and answers a plain `{ok:true}` — while its own summary promises "via its current routing". |
| #934  | medium   | `PUT` accepts `patternRef`/`patternArgs`, the controller drops them, and the save nulls a stored pattern reference on every edit.                                        |
| #917  | —        | A **third** copy of the raw-error echo, inlined in `testEventForAdmin`. Noted on the issue so the fix reaches all three action endpoints rather than only `safeError`.   |

### #934 is three layers disagreeing

The request schema declares both pattern fields and is `additionalProperties: false`, so they are
valid input by design. The service validates them three ways. The controller destructures
`{ audience, subject, body }` and forwards `{ subject, body }` — and it is the service's only caller.

The proof is the **status code**, not the stored row: `email` does not support patterns, so had the
fields been forwarded, `pattern_not_supported_for_kind` would have made the request a 400. It is a
200, which can only mean the service never saw them.

The half that will bite is the second: `saveTemplateForAdmin` writes `patternRef ?? null` on every
save and the controller guarantees `undefined`, so any stored reference is erased by the next edit,
including one that only changes the subject. Latent today — no event declares an SMS channel — and
live the moment one does.

### #931 is the endpoint contradicting its own documentation

`src/routes/admin/notification-events.routes.ts:202` says _"Send a test of this event to yourself via
its current routing"_. The current routing is what `testEventForAdmin` does not read.

## 🔴 The methodological finding, and it cost a correction

**`notify` does not call a provider.** It writes a `QUEUED` delivery row and enqueues a job; the
worker sends later. The two action endpoints on this surface send inline.

The first draft of the routing scenarios asserted `providerMock.send` for both, got zero calls on
both sides of every toggle, and read exactly like a passing test. It was not: the baseline was zero
too. That is the _"a green that cannot tell two hypotheses apart"_ shape from the lane contract, and
it reached as far as the first version of #931's evidence table before the enabled side was
measured.

Two consequences, both kept:

1. every toggle scenario asserts the **enabled** side as well, so "zero after disabling" means
   something;
2. #931 carries a correction naming the two observables and the row that was missing. The defect was
   unchanged; the description of how it was observed was not honest enough.

The helper that does this is commented with the measurement rather than the conclusion, so the next
reader inherits the reason and not just the rule.

## Two hypotheses tested and refuted

Recorded because a bundle that reports only what it found reads as though nothing else was looked at.

- **The ambient `siteName` looked like a defect.** Ten event files use `{{siteName}}` in templates
  the instance ships with, and no event declares it in `variables`. If the editor were handed only
  the declared list, the shipped default could not be saved back. Measured through the API before
  filing anything: `AMBIENT_TEMPLATE_VARIABLES` is appended, the default re-saves verbatim, and
  preview reports nothing unresolved. Not a defect — and now a scenario, because it is exactly the
  kind of invariant that regresses quietly.
- **The stale-row margin looked like it was defeated one layer down.** `listEventsForAdmin` takes
  `registry + 50` so a retired event's row survives the read, and the grouping step below it keeps
  only declared group keys — which would drop the rows the margin was fetched for. Measured:
  `groupOf` falls back to `ops_platform`, so both halves cooperate. Not a defect, and asserted,
  because either half alone leaves the row invisible while the other's comment still claims it is
  handled.

## Sabotage — six, each predicted before the run

Each anchor asserted unique, each restored with `git checkout -- <explicit path>`.

| #   | Sabotage                                                           | Predicted                             | Measured          |
| --- | ------------------------------------------------------------------ | ------------------------------------- | ----------------- |
| 1   | `groupRoutes` stops skipping a disabled step                       | route-toggle S1, S2, S3; test-send S4 | as predicted      |
| 2   | `notify` stops checking `event.isEnabled`                          | event-switch S1; test-send S3         | as predicted      |
| 3   | `groupOf` drops the `ops_platform` fallback                        | list S2, S3                           | as predicted      |
| 4   | the event test send stops echoing the provider                     | test-send S5                          | as predicted      |
| 5   | the ambient variables are no longer declared                       | 3 scenarios                           | **6** — see below |
| 6   | apply the #934 **fix**: the controller forwards the pattern fields | PUT S4 red, S5 green                  | as predicted      |

**Sabotage 5's prediction was incomplete**, and the three extras are not all the same kind:

- **preview S1** and **PUT S2** went red through **assertions I wrote**, both of which use the
  ambient variable in the body they submit or the output they check. That is the property failing.
- **PUT S5** went red through a **bystander**. Its payload reuses the shipped default's body as a
  fixture, so the request 400s before it reaches the property S5 is about.

Recorded rather than tidied: a scenario that goes red for a reason it is not testing is a scenario
whose red says the wrong thing.

**Sabotage 6 is inverted on purpose.** Two scenarios document #934, so they must respond to its
repair — and the honest result is that the minimal fix reddens one and not the other, because
forwarding the fields addresses the discard and not the erasure. That is what the issue says, and
the sabotage is the evidence for it.

## Verification

- `npm run typecheck` — clean, exit 0.
- `npx vitest run test/endpoint/admin` — **58 files, 955 passed, 0 skipped**.
- `npx vitest run test/endpoint/_meta/` — **21 files, 146 passed**.
- `perf: pending` — not benchmarked, per the round's split.

Nothing is skipped in this bundle. Both defects are asserted as they behave today, with the expected
behaviour on the issue, so the repair reddens the scenario that documents it.

**No product source was changed by this bundle.**
