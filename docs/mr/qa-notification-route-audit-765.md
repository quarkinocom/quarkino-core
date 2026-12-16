# The notification route audit now records what the route became

Closes **#765**. A behaviour change rather than a QA bundle: the issue was filed out of T30.95
because changing behaviour inside a QA bundle is out of that bundle's scope, and the tests it left
behind assert the gap and name the issue. This closes the gap and turns those assertions round.

## What was wrong

All three route mutations went through one local helper that passed no `metadata`:

```ts
function audit(request: FastifyRequest, key: string, action: string) {
  return recordAudit(
    {
      actorId: request.user.userId,
      action,
      targetType: AuditTargetType.NotificationEvent,
      targetId: key,
    },
    request.log,
  );
}
```

So the log said _somebody changed this event's routing_ and nothing else — and all three wrote
`notification_event.update`, the same string a plain event edit writes, so an append, a removal, a
reorder and "somebody switched this event off" were one entry type.

That matters because a routing change decides which gateway a customer's message leaves by and what
it costs, **and the next message uses the new order without a restart**. There is no deploy record
to read instead. The log is the only account there is.

## What it records now

Each mutation writes its own action and carries the resulting route:

| endpoint                        | action                             |
| ------------------------------- | ---------------------------------- |
| `POST …/channels/{kind}/steps`  | `notification_event.route_append`  |
| `DELETE …/route-steps/{stepId}` | `notification_event.route_remove`  |
| `PUT …/channels/{kind}/order`   | `notification_event.route_reorder` |

```json
{ "routes": [ { "stepId": "…", "channelKind": "email", "audience": "USER",
               "channelId": "…", "position": 0, "isEnabled": true }, … ] }
```

Three decisions, each of which could reasonably have gone the other way:

**🔴 The order is computed in the controller, not taken from the read.** `findEventWithRoutes`
already returns the steps sorted by kind, audience and position — and that is exactly why the audit
does not lean on it. This metadata's entire content is an **order**, so a repository clause anyone is
free to change would be an unstated premise of an auditor's record. The one thing the row asserts is
the one thing it computes.

**The whole event's routes, not the mutated one.** A removal knows only a step id, so there is no
route to scope it to without reading the event back a second time. And the question an auditor
actually has is _where does this event's message go now_, which the whole set answers and a fragment
does not.

**`patchEvent` and `patchEventChannel` keep `notification_event.update`.** AC2 asks for the three
route mutations to be distinguishable from each other and from a plain event edit, and that is what
this does. `patchEventChannel` is arguably a routing change too — it rebinds a step's channel — and
it remains lumped with the plain edit. Flagged rather than fixed: widening the scope of a behaviour
change past its issue is how a one-file change becomes three.

## Consequence worth stating

`action` is `{ type: "string" }` in the audit-log read schema — an open vocabulary, no enum — so this
is not a spec change and needs no `docs/api-versioning.md` row or `breaking-change` label. But it is
visible: anything filtering `action=notification_event.update` loses three kinds of entry it used to
catch. That is the point of AC2 rather than a side effect, and a reader of the log wants to know it.

## The tests

`test/endpoint/admin/notification-route-ordering.test.ts` — **21 → 22**.

|                  |                                                                                                                                                              |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **S8** (append)  | was: _"the audit does NOT carry the resulting order (#765)"_ → now asserts the action and the order, with the appended step's own channel on it              |
| **S7** (reorder) | was: _"the row cannot say what the order became"_ → now asserts the recorded order equals the permutation asked for **and differs from the one it replaced** |
| **S7** (removal) | **new** — the delete had no audit scenario at all                                                                                                            |

**What makes the reorder an assertion rather than a shape check:** the recorded order is compared
against the permutation that was _replaced_, not merely checked for being an order. A snapshot taken
one write too early contains a perfectly well-formed route and answers the auditor's question wrongly
— only the comparison against the previous order tells those apart. The sabotage list below contains
exactly that mutation, because a test that cannot fail on it is not testing the thing the issue asks
for.

The removal is the sharpest of the three for a different reason: it is the one mutation whose result
**cannot be reconstructed afterwards**, because the row is gone. A log naming only the step id leaves
an auditor unable to say what is left.

## The sabotage runs

Ten single-file edits, each at an anchor asserted unique, each restored with
`git checkout -- <path>`. Nine reddened exactly the scenario that claims the rule:

| Sabotage                                                | Went red             |
| ------------------------------------------------------- | -------------------- |
| the append stops carrying the resulting order           | S8                   |
| the removal stops carrying the resulting order          | delete S7            |
| the reorder stops carrying the resulting order          | order S7             |
| the append goes back to the shared action string        | S8                   |
| the removal goes back to the shared action string       | delete S7            |
| the reorder goes back to the shared action string       | order S7             |
| 🔴 the snapshot records the route **reversed**          | all three (3 failed) |
| 🔴 the snapshot is taken **one write too early**        | order S7             |
| the snapshot drops the bound channel from each step     | S8                   |
| the explicit sort is removed, trusting the read's order | **nothing**          |

The eighth is the one that matters most. Taking the snapshot before the write instead of after
produces a perfectly well-formed route, of the right length, with real ids — and only the reorder
scenario catches it, because it is the only one comparing the recorded order against the order that
was _replaced_. An assertion that checked the metadata "contains an order" would have passed.

### 🔴 And the tenth is the interesting one, so it got a second experiment

Removing the controller's explicit sort reddened nothing — which reads as _the sort is redundant, the
repository already orders the rows._ That reading is wrong, and a single-file sabotage cannot tell
which:

|                      | the repository's `orderBy` | the controller's sort | audit assertions       |
| -------------------- | -------------------------- | --------------------- | ---------------------- |
| shipped              | correct                    | present               | green                  |
| single-file sabotage | correct                    | **removed**           | green — proves nothing |
| **A**                | **scrambled**              | present               | **green** — 3 of 3     |
| **B**                | **scrambled**              | **removed**           | **red** — 3 of 3       |

A is the claim the code comment makes, measured: with the read handing it a scrambled order, the
audit still records the true one. B is the control that makes A mean something — remove the sort and
the same scrambled read corrupts every audit row.

So the sort is not defensive decoration; it is the independence it claims, and the reason the
one-file sabotage was silent is that the two layers agree **today**. The general shape, which is the
paired-guard one from the other side:

> **A single-file sabotage of one of two agreeing layers cannot distinguish redundant from
> independent.** To show a guard does not depend on another layer, break _the layer it claims not to
> depend on_ and check the claim still holds — then remove the guard and watch it fail. One
> experiment is an anecdote; the pair is the measurement.

Both A and B also redden two unrelated scenarios — the append's positions and the send-order proof —
which is correct and is what tells you the repository sabotage actually landed.

🔴 **One process note, because I walked into a hazard that is already written down.** The first
sabotage run destroyed the work: `git checkout -- <path>` restores from the index, and the controller
edits were not yet committed, so the "restore" reverted them to `main`. The rule as it is usually
stated — _restore with `git checkout --`, never from a `/tmp` copy_ — is a restore instruction with
an unstated precondition. **Commit before you sabotage**, and the precondition belongs in the rule's
own sentence rather than in a separate line about uncommitted work.

## The fast check

Branched off `ccbf07d2`, the current `main`.

```
npm run typecheck                                   four tsconfigs, clean
npx vitest run test/endpoint/admin                  124 files · 3640 passed | 128 skipped (3768)
npx vitest run test/endpoint/notifications            1 file  ·   17 passed (17)
npx vitest run test/endpoint/_meta/                  21 files ·  152 passed (152)
```

The whole `admin` area rather than the one file, because the changed action strings are a shared
vocabulary and the point of running an area is to catch the assertion you did not know existed. The
`notifications` directory is run too: the route mutations live under `admin/` but the surface they
touch does not.

No other directory under `test/endpoint/` has `admin` as a prefix, so this number is about what it
says it is rather than about `admin` plus whatever else the substring reached.
