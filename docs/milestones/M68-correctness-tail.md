# Milestone M68 — Round-5 Correctness Tail (task breakdown)

Round 6, lane D. Brief: `docs/milestones/R6-D-m68-correctness-tail.md`. Standing rules:
`docs/milestones/lane-contract.md`.

|                  |                                                                  |
| ---------------- | ---------------------------------------------------------------- |
| issues           | **#677**, **#678**, **#686**, **#681**                           |
| bundle ids       | `T30.150`–`T30.154` (one will be used)                           |
| migrations       | `20260903400000`–`20260903409999`                                |
| database / Redis | `qc_r6d` / 6397 — provisioned, `worker-isolation.test.ts` passes |
| branch           | `mhr/milestone-m68-correctness-f0af3f`                           |

**This breakdown is deliberately short.** All four issues already carry full acceptance criteria and
they are the specification; restating them here would be the longer-than-the-work document the brief
warns against. What is below is only what the issues do **not** settle: what I found in the tree that
changes the plan, the decisions those findings force, and the task order.

---

## The through-line

**Three of the four are cases where the system already believes something it cannot prove.** A refund
ledger with no gateway reference reconciles by amount and timestamp. A held `ERROR` claim keeps money
out of the refundable total permanently with no operator path out. A spend alert compares a number
that is not money in any currency against a threshold of the same kind.

M50's framing covers all three: **a total can be a specification or a detector, and the two are
compatible only if you say which one you are using it as.**

#681 is the odd one out and is latent — no event declares `push`, so nothing is broken until somebody
declares one.

---

## Findings — read before the decisions

Each was checked in the tree, not recalled.

### F68.1 — 🟠 #686 AC 1 describes the report doing something the report does not do

AC 1 asks the alert to convert "at the rate **in effect when each attempt was made**, exactly as
#349's report does". The report does not do that, and could not:

- The **cost** is frozen at send time, because `costMinor`/`currencyCode` are written onto the attempt
  row by the provider and never revised (`notification.reports.ts:40-45`). That is the property AC 1's
  prose is really describing, and it already holds.
- The **FX conversion** is taken at **one instant for the whole report** —
  `convertAt = ctx.window.to > ctx.now ? ctx.now : ctx.window.to` (`notification.reports.ts:135`) —
  and looked up once per source currency, not once per attempt.

So converting per-attempt-date in the alert would make the alert and the report **disagree**, which
contradicts AC 6 ("the alert's own number equals the report's published basis") and AC 4 ("they call
one function"). Two of the issue's own criteria refuse the third's literal reading. → **D68.5.**

### F68.2 — 🟠 the alert's basis and the report's rows already differ by refused sends

`spendByChannelBetween` excludes `outcome: { not: "REFUSED" }`; `spendBetween` does **not**
(`notification.repository.ts:485-491`). `countAttemptsBetween` beside it does. So the alert's basis
already includes refused attempts and the report's rows already exclude them.

It is invisible today because a refusal never reaches a provider and so carries `costMinor = 0` by
construction — the two sums coincide **by accident of a default**, not because they are the same
question. AC 6 asks the two to agree; agreeing for a reason is the point. Folded into D68.5.

### F68.3 — 🔴 the identical currency defect exists a second time, and #686 does not name it

`src/services/automation/usage.service.ts:125` fires `automation.spend_threshold` from
`automation.repository.ts:77`:

```ts
const result = await prisma.modelUsage.aggregate({ _sum: { costMinor: true }, where: { … } });
```

No grouping by currency, and `ModelUsage.currencyCode` is **non-nullable** — so every row has a
currency and the sum crosses all of them. It is the same alert, the same policy (D45.4, inherited by
M41 T41.1g unchanged), and the same missing ceiling behind it.

**This is a scope question, not a design one, so I am not deciding it here.** → **Q68.1.**

### F68.4 — 🟢 the export bundle already answers what a new reference column owes

`OrderRefundAttempt` is `holds: "personal"`, `export: "full"` (`personal-data.ts:820`), and is
**rendered** by `export-records.ts:122`, with the rendering asserted case-by-case in
`export-bundle.test.ts:292`. That test already asserts the bundle withholds `providerRef` and
`idempotencyKey` — "none of the shop's own tokens". A refund reference is the same kind of thing.
→ **D68.6.**

### F68.5 — 🟢 #681's ternary is at two call sites, and the issue names one

The issue cites `notify.ts:422`. The current file has it in `resolveGroupRecipients`, **twice**:

- `notify.ts:407` — `destination: group.kind === "inbox" ? profile!.id : address` (addressed);
- `notify.ts:435` — the same expression for **anonymous** recipients, which the issue does not mention.

Both are the defect. The anonymous branch also cannot supply a user id at all when there is no
account, which is why AC 3's recorded skip has to cover it.

### F68.6 — 🟢 there is no runtime seam to register a notification event

`events/registry.ts` builds a frozen map at module load and exports `buildRegistryForTests` only for
the duplicate-key guard. #681 AC 5 (an integration test showing a real device subscription receive a
push) therefore has to mock `events/registry.js`'s `getEventDefinition`, which is the shape
`admin-notification-channels.test.ts:19` and four others already use for the **provider** registry.
No new seam is added — AC 6 says no existing event's behaviour changes, and declaring `push` on a
shipped event to make a test possible would break that.

### F68.7 — 🟢 registries and pinned counts this milestone does **not** move

Checked so the report can say it was checked, not assumed:

- **No new model.** `OrderRefundAttempt` gains columns only, so `personal-data.ts`,
  `scoped-tables.ts` (`scoped("Order")`, line 157), `retention/policy.ts` (line 507) and the
  leakage-matrix factory all stand unchanged. `history/registry.ts` does **not** track it — so
  `captureChange` is not owed, and `history-writes.test.ts` has nothing to say about the new writes.
  (This is the M50 defect's exact shape, so it was checked rather than assumed.)
- **`METERED_ENDPOINTS` does not move — pinned count stays 19.** Metering asks "does this endpoint
  spend money or a provider quota". Resolving a stuck attempt **calls no gateway**: it writes a
  decision and may release a claim. It gets the ordinary admin tier with that reason recorded. The
  named `movesMoney` list in `rate-limit-policy.test.ts:147` is about endpoints that reach a gateway,
  and neither new endpoint does.
- **The notification event count is a floor, not a pin** —
  `admin-notification-events.test.ts:195` asserts `>= 101`. No collision with another lane.

---

## Decisions taken

Each one needs approval before its task starts. None of them is a re-opening of an owner decision.

### D68.1 — #677: the port returns a **union**, so a provider cannot silently return nothing

`refund()` becomes `Promise<RefundReference>` where:

```ts
export type RefundReference = { kind: "gateway"; ref: string } | { kind: "none"; reason: string };
```

A discriminated union rather than `Promise<{ ref?: string }>`, because the DoD's "must not be
additive-with-a-default in a way that lets a provider silently return nothing" is a **type**
obligation: with a union, a provider that issues no reference must say so in a branch, and the
compiler refuses a provider that returns neither. Stripe returns `{ kind: "gateway", ref: refund.id }`;
the offline provider returns `{ kind: "none", reason: … }` — a declared outcome, not an empty string
(AC 3).

Modelled on `MandateChargeOutcome` in the same file, which is already "what happened, classified —
never a boolean".

### D68.2 — #677 AC 4: **two columns**, so null never means two things

```prisma
refundRef       String?           @map("refund_ref")
refundRefSource RefundRefSource?  @map("refund_ref_source")
```

with `enum RefundRefSource { GATEWAY  NONE  OPERATOR }`.

Read them as a pair and every combination is one fact:

| `refundRefSource` | `refundRef` | means                                                             |
| ----------------- | ----------- | ----------------------------------------------------------------- |
| `null`            | `null`      | **the call has not answered yet** — nothing has been established  |
| `GATEWAY`         | set         | the gateway reported this reference                               |
| `NONE`            | `null`      | this gateway **issues no reference**, and said so                 |
| `OPERATOR`        | set         | a person obtained it from the provider and entered it (#677 AC 6) |

One nullable column with a sentinel string would have collapsed rows 1 and 3 — the "null must not
mean two things" the issue warns about. Row 4 is what makes an entered reference distinguishable from
a reported one without reading a second table.

`refundRef` is a plain column: it is not a credential, is not boxed, and is readable with the ordinary
refund-read capability (AC 7). Its doc comment states the symmetry with
`SubscriptionChargeAttempt`'s reference, per the DoD.

### D68.3 — #678: the outcome enum does **not** grow; the human decision is its own columns

`RefundAttemptOutcome` keeps `PENDING | SUCCEEDED | FAILED | ERROR`. A resolution writes the terminal
outcome the operator established, plus:

```prisma
resolvedAt        DateTime?  @map("resolved_at")
resolvedByActorId String?    @map("resolved_by_actor_id")
resolutionNote    String?    @map("resolution_note")   // required by the route, never blank
```

**`answeredAt` means the gateway answered. `resolvedAt` means a person decided.** They are never both
set, and that is the AC 3 distinction stated as a fact rather than as a paraphrase — a human decision
cannot be mistaken for the provider's own answer by any reader, including a later aggregate.

Three reasons for not adding `RESOLVED_SUCCEEDED` / `RESOLVED_FAILED`:

1. **The invariant.** AC 7 is `Σ SUCCEEDED + Σ held == refundedCents` (D50.15). New terminal values
   would oblige every sum over `SUCCEEDED` to be widened, in code nobody is otherwise editing — the
   "behaviour change where no reviewer would look" this lane exists to avoid.
2. **AC 4 falls out for free.** Resolving refuses anything already `SUCCEEDED` or `FAILED`; after a
   resolution the row _is_ one of those, so a second resolution is refused by the same rule.
3. **The OpenAPI gate.** Adding a value to a response enum is a declared breaking change (M49). The
   resolution surface returns the attempt, so a new value would need the `breaking-change` label for
   a change that is purely internal bookkeeping.

`OrderReopen` is the precedent for the shape — actor, required reason, `Restrict` on the parent — and
the columns live on the attempt rather than in a satellite table because an attempt is resolved **at
most once**, where an order is reopened repeatedly.

### D68.4 — #678: the capability, on the `orders.reopen` precedent exactly

- catalog: `{ key: "orders.refund_resolve", group: "commerce", actions: ["create"] }`
- legacy alias: `"order_refund_resolve:manage": { resources: ["orders.refund_resolve"], actions: MANAGE }`
- migration: the JOIN-guarded `VALUES … JOIN "roles"` shape of
  `20260902300400_m50_order_reopen_capability`, granting `role_sys_developer` and
  `role_sys_super_admin` only (#552 — it cannot insert blind).

Three segments, because `grantCovers` matches segment-wise and a two-segment `orders.*` must not reach
it. `orders.process` — the grant that refunds — deliberately does **not** cover it: the person who
issued the refund should not be the person whose word settles what became of it.

The DoD's "a test BUILDS an operator holding it and passes the gate" is an acceptance criterion of the
task, not a claim in this document.

### D68.5 — #686: **one** converted-spend function, converting at the window's own instant

`spendBetween` is replaced by a function that groups by currency, converts each group to the instance
currency at `convertAt = min(window.to, now)` through the same `findLatestExchangeRate` + `Money`
path the report uses, excludes `REFUSED`, and returns **both** halves:

```ts
{
  convertedMinor: number;
  currency: string;
  unconvertible: {
    currencyCode: string;
    costMinor: number;
  }
  [];
}
```

The report and the alert both call it, so AC 4 and AC 6 hold by construction rather than by
comparison. The unconvertible list is AC 2: a currency with no rate on or before the conversion date
is **named**, never dropped and never coerced at today's rate.

**This deviates from AC 1's literal wording** — per-attempt FX rather than per-report FX — and F68.1
is why: two of the issue's own criteria require the alert to match the report, and the report converts
at one instant. AC 1's _purpose_ is preserved in both dimensions: the cost is what was charged at send
time, and a past period never converts at today's rate. Flagged rather than absorbed.

`meta.alertBasisNote` is **deleted** and `meta.alertBasisMinor` keeps its name with a note that now
says what it is rather than what is wrong with it (AC 5).

### D68.6 — #677: `refundRef` is **withheld** from the personal-data export

`export-bundle.test.ts:292` already establishes the line: the bundle renders the attempt's amount,
currency, outcome, refusal reason and timestamps, and withholds `providerRef` and `idempotencyKey` as
the shop's own gateway tokens. A refund reference is the shop's token by the same reading — it is the
handle _we_ use to ask the gateway a question, and #677's own justification for it is reconciliation
and a support desk, both of them shop-side.

So: no new field in the bundle, and the existing "none of the shop's own tokens" case gains
`refundRef` and `refundRefSource` to its asserted-absent list. A disclosure decision recorded rather
than left to whoever next reads the renderer.

### D68.7 — #681: the declaration is `CHANNEL_ADDRESSING`, in `channels/kinds.ts`

```ts
export const CHANNEL_ADDRESSING: Readonly<Record<ChannelKind, "user" | "address">> = {
  email: "address",
  sms: "address",
  inbox: "user",
  push: "user",
};
```

Beside the kind definition, per the DoD — `kinds.ts` is where a kind is defined, and it is already
the file `events/define.ts` reads without pulling in a provider. `Record<ChannelKind, …>` makes the
omission of a new kind a **compile** failure; the structural test (AC 4) is the runtime half that also
fails when the type is widened by hand.

### D68.8 — task order: **#677 before #678**, one small deviation from the brief

The brief suggests "#678 and #677 together, in that order". I propose the reverse, for one concrete
reason: **#677 AC 6 puts the operator's hand-entered reference on #678's own surface.** Building #678
first means writing its request schema, its service and its endpoint test, then reopening all three a
task later to add a field and a column. Both are small; writing each once is smaller.

Nothing else changes — they still ship as one pair, in one merge request, and #678 still carries the
customer-facing half. Say the word and I will swap them back.

---

## Open questions — the one thing I will not decide in the worktree

### Q68.1 — does F68.3's twin defect belong to this lane?

The AI-automation spend alert has the same defect as #686, in a second file, against a second ledger.

**My recommendation is to fix both here**, because the whole cost of #686 is the shared converter and
its tests; applying it to `ModelUsage` is a second call site and a second seeded case. Leaving the
twin means the project holds two answers to one question — with one of them known wrong and written
down as such — which is the arrangement the lane contract refuses.

**Against it:** it is scope the owner did not ask for, in a milestone (M45/M61's subject) that is not
mine, and #686's own provenance note is a lane declining to do exactly this kind of reach.

If the answer is no, I will file it as an issue against M61 with F68.3's evidence and carry on. **This
blocks nothing** — T68.3 is built the same way either way, and the twin is one extra call site at the
end of it.

---

## Task order

```
T68.1  #677 — the port and the reference column        (no deps)
T68.2  #678 — resolving a stuck attempt                (deps: T68.1)
T68.3  #686 — the converted spend basis                (no deps)
T68.4  #681 — the channel addressing declaration       (no deps)
```

T68.3 and T68.4 are independent of the pair and of each other. Built in the listed order because the
pair is the milestone's reason for existing, #686 is the control the owner's uncapped-spend policy
depends on, and #681 is latent.

---

### T68.1 — #677: the refund port reports the gateway's reference `effort:M` · deps: none

Implements #677 AC 1–5 and AC 7. AC 6 lands with T68.2, which is where the operator surface is.

**Work**

- `providers/types.ts` — `RefundReference` (D68.1); `refund()` returns it.
- `stripe.provider.ts` / `lib/stripe/stripe.ts` — `refundPaymentIntent` returns the refund's `id`
  from the response body it already parses and discards.
- `offline.provider.ts` — `{ kind: "none", reason: … }`, replacing the no-op's `Promise<void>`.
- Migration `20260903400000_m68_refund_reference` — the two columns and the enum (D68.2). Additive,
  nullable, **no backfill** (AC 5).
- `refund-claim.ts` — `answerAttempt` records the reference on `SUCCEEDED`; `refundRefSource` stays
  null on `PENDING`/`ERROR`, which is the "has not answered yet" row of D68.2's table.
- `export-records.ts` / `export-bundle.test.ts` — the withheld-token case gains both columns (D68.6).

**Acceptance criteria** — #677's, plus:

1. A provider that returns neither branch of `RefundReference` **does not compile**. Asserted by a
   typecheck-level case, not by prose.
2. An `ERROR` attempt has `refundRefSource = null`, and a `NONE` attempt has `refundRefSource = NONE`
   with `refundRef = null` — the two-meanings-of-null case the DoD names as most likely to be lost,
   with its own test.
3. The migration leaves an existing row's two columns null, asserted against a row written before it.
4. The Stripe reference is asserted against a **recorded `/v1/refunds` response body** in
   `test/unit/stripe-client.test.ts`, which already drives the client through a `fetch` mock.

**Sabotage** — make `refundRefSource` default to `GATEWAY` on an `ERROR` attempt; AC 2's case must
fail naming the source, not merely "a column differs".

---

### T68.2 — #678: an operator resolves a stuck attempt `effort:M` · deps: T68.1

Implements #678 AC 1–8 and #677 AC 6. **Bundle `T30.150`** — two endpoints, one resource:

- `GET /admin/refund-attempts` — the attempts needing a decision: `ERROR`, and `PENDING` older than a
  threshold (AC 8). A resolution surface nobody can find is one nobody uses.
- `POST /admin/refund-attempts/{id}/resolve` — body: `outcome` (`SUCCEEDED` | `FAILED`), `note`
  (required, non-blank), `refundRef` (optional → `refundRefSource = OPERATOR`).

**Work** — the capability and its JOIN-guarded migration (D68.4); the resolution columns (D68.3) in
migration `20260903401000_m68_refund_resolution`; a `refund-resolution.service.ts` beside
`refund-claim.ts`; an audit entry; a new `src/i18n/messages/{en,fa}/order-refund.ts` catalogue for the
refusals; `bundle-map.ts` + `gen:inventory` + `gen:bundles`.

**Acceptance criteria** — #678's, plus:

1. Releasing takes the order's row lock **the same way `releaseOrderRefund` does** — the release is
   `releaseOrderRefund`, not a second implementation of it.
2. AC 6's concurrency case stages the race at the smallest unit that carries the property, per the
   lane contract: two `app.inject`s serialise and prove nothing. The two resolutions race the service,
   and the assertion is on `Order.refundedCents`, not on a row count.
3. AC 4's refusal names **which** rule refused — `refund_resolution.already_terminal`, distinct from
   the capability refusal and from "no such attempt". Two rules that reject the same input for
   different reasons must be told apart by the message key.
4. `answeredAt` is null and `resolvedAt` is set on every resolved row, and a test asserts no row ever
   carries both.
5. D50.15 in `docs/milestones/M50-money-traceability.md` is updated to point here instead of recording
   the gap (the issue's DoD).

**Sabotage** — (a) remove the `FOR UPDATE` from the release path; AC 6's race must fail on the money.
(b) let a resolution set `answeredAt`; AC 4 above must fail. (c) drop the capability from the route;
AC 5's gate case must fail on the gate, not on a 404.

---

### T68.3 — #686: the spend alert compares money `effort:M` · deps: none

Implements #686 AC 1–6.

**Work** — the shared converted-spend function (D68.5) in
`repositories/notifications/notification.repository.ts` + a small service-side converter; `spendSince`
and `spendBetween` collapse onto it; `usage.service.ts` passes the converted figure and the
unconvertible list; `notification.spend_threshold` gains the variables and says the currency in its
body; `SPEND_ALERT_KEY`'s unit is stated where it is configured (`limits.ts`, AC 3);
`meta.alertBasisNote` removed and `alertBasisMinor` re-noted (AC 5); the metered-provider policy note
updated (the issue's DoD).

**Acceptance criteria** — #686's, plus:

1. AC 1's test seeds **two** currencies with two different rates. With one they coincide and the
   assertion proves nothing — this is the test that distinguishes the fix from the defect.
2. AC 2's test seeds an attempt in a currency with **no rate at all**, and asserts both that the total
   excludes it and that the alert body names it. A total that quietly excludes rows is the same defect
   one step over.
3. AC 6 asserts the alert's number equals `meta.alertBasisMinor` from the report **run over the same
   window**, in the two-currency fixture.
4. Refused attempts are excluded from the basis, matching `countAttemptsBetween` and
   `spendByChannelBetween` (F68.2), with a case that gives a refused attempt a non-zero `costMinor` —
   otherwise the default hides the difference.

**Sabotage** — restore the naive `_sum` and watch AC 1 fail on the amount and AC 6 fail on the
disagreement. Then drop the unconvertible rows silently and watch AC 2 fail on the body.

---

### T68.4 — #681: a channel declares what it addresses `effort:S` · deps: none

Implements #681 AC 1–6.

**Work** — `CHANNEL_ADDRESSING` in `channels/kinds.ts` (D68.7); `resolveGroupRecipients`'s **two**
ternaries (F68.5) become one lookup; the no-account skip covers every `user`-addressing kind rather
than `inbox` alone; a structural test in `test/unit/` refusing a kind with no entry.

**Acceptance criteria** — #681's, plus:

1. AC 4's structural test derives its corpus from `CHANNEL_KINDS`, so a kind added without an entry
   fails — asserting the **corpus size** as well as the verdicts, per the lane contract's
   "a rule that never opens a file reports nothing about it".
2. AC 3's skip is asserted for `push` specifically, with the same recorded reason shape `inbox` uses.
3. AC 6's "the email path is untouched" is asserted over the shipped registry — every event whose
   channels are email/inbox only still resolves to the same destinations.

**Sabotage** (the DoD names it) — point `email` at `"user"` in `CHANNEL_ADDRESSING` and watch the
structural test name the channel and the mismatch. Then delete `push`'s entry and watch it fail to
compile **and** fail the test — both halves, because the type is the first guard and somebody widening
it by hand is why the second exists.

---

## Definition of Done — milestone

- [ ] All four issues' ACs met or explicitly reported unmet, with reasons.
- [ ] Every guard verified by breaking the code, watching it fail on the right assertion, and
      restoring with `git checkout --` from a **clean** tree.
- [ ] The full gate, six commands unpiped, exit codes read.
- [ ] `test/endpoint/_meta/` run at the end of **every** task that writes a tracked model, not only
      T68.2.
- [ ] `docs/mr/mhr-milestone-m68-correctness-f0af3f.md` current, per task, in the same commit.
- [ ] No AI trace anywhere.
- [ ] Coordinator told about anything that constrains another lane's code. **Nothing here does** — no
      new structural rule reaches outside `src/services/notifications/channels`, and the one new
      registry entry (`CHANNEL_ADDRESSING`) constrains a file no other lane is writing.
