# R5-C — M51, Notification Preferences & Delivery Truth

**Read `docs/milestones/R5-shared-lane-contract.md` first.** It carries your block allocation, the registry map, the sabotage rules and the green gate. This file carries only what is yours.

**Your bundle block is `T30.135`–`T30.139`**, corrected on 2026-09-02 — the original `130`–`134`
has moved to M50, whose own block turned out to be spent.

## What this milestone is

The notification engine can send on several channels and has passed a hundred events. Two things it
cannot do: **a recipient cannot choose what reaches them**, and **the system does not know whether
anything arrived.** "Sent" is the strongest word it can say, so a number disconnected six months ago
looks identical to one that received the message.

| issue    | title                                 | effort |
| -------- | ------------------------------------- | ------ |
| **#341** | Per-user channel preferences          | M      |
| **#344** | Event groups                          | S      |
| **#343** | Template preview and test send        | S      |
| **#342** | Delivery receipts and read tracking   | M      |
| **#346** | Digest notifications                  | M      |
| **#350** | Localised sender identity per channel | S      |
| **#349** | Provider cost reporting               | S      |
| **#228** | Remark mentions and notification      | M      |
| **#317** | Claim SLA and ageing alerts           | S      |

Every one already carries numbered acceptance criteria and a task-specific DoD.

## Order is forced here, unlike the other lanes

**#344 (event groups) must come first.** A preference per individual event does not scale past a
hundred events; the group is the unit #341 addresses, and #346 reads the same declarations. Build the
grouping, then everything else.

Then **#341**, then the rest in any order that suits you. **#349** wants #342's delivery data to be
honest, so put it after.

## Owner decisions, already taken

### #341 — what a recipient may NOT switch off: **security and money only**

The closed mandatory set is: suspicious sign-in, password change, email change, second factor
enabled or disabled, payment receipt, payment failure, refund.

**Everything else is suppressible — order lifecycle included.** The owner considered adding order
confirmation, shipment and delivery to the mandatory list and declined: a customer who does not want
those messages should be able to stop them.

Declare the set **in code, as one closed list with a doc comment justifying each member**, not as a
flag each event sets for itself. The per-event flag was considered and declined for a specific
reason: the boundary drifts a milestone at a time and nobody ever sees the whole list.

Anything `consent.ts` classifies as **marketing defaults to OFF** and must be switched on
explicitly. Opt-in, never opt-out.

### #342 — **build the open and click tracking**, not only delivery

The owner chose delivery receipts **plus** open and click tracking, over the narrower delivery-only
option, knowing what it costs. AC 8 of the issue said the default answer was no unless the owner said
otherwise; the owner has said otherwise, so build it — and build it with the obligations that come
with it:

- 🔒 An open pixel and a rewritten click URL record a person's behaviour. The tracking data is
  **personal data**: classified in `personal-data.ts`, included in a person's own data export,
  removed on erasure, and given a retention policy that is **shorter** than the message's own — the
  aggregate is what has lasting value, the per-person event does not.
- 🔒 It must be **classified under `consent.ts`** alongside the marketing classification, and it must
  be possible for a recipient to be excluded from it. Decide and test what an excluded recipient's
  messages look like: no pixel, and unrewritten links.
- 🔒 A rewritten click URL is an **open-redirect surface**. It resolves only to the destination stored
  with the message; a caller-supplied target is refused. This has its own test.
- The tracking endpoints are **public and unauthenticated**, so they carry the
  `public-unauthenticated` rate-limit tier, and a request for an unknown token answers exactly as one
  for a known token does — never an oracle.

Record all of this as a numbered decision in your milestone doc, because a reader six months from now
will otherwise assume the default answer was taken.

## Things that will bite

- **#343's preview must send nothing, queue nothing and bill nothing.** Assert the provider mock
  received no call and the usage ledger did not move. And **#343's test send may only ever reach the
  requesting operator's own verified address** — a caller-supplied destination turns this into a way
  to send arbitrary messages to arbitrary people. Sabotage it by supplying a foreign destination.
- **#342's callback can arrive before the send transaction commits.** Providers do this. It must be
  retried or parked, never lost. That race has its own test.
- **#342's webhook verifies its HMAC before it parses the payload**, and answers identically for a
  known and an unknown attempt id.
- **#346's digest must never wrap a single event.** "1 update" as a wrapper is the reader-facing
  failure. And the window's close takes a lock — genuinely concurrent test, `sum(xmin)` + `count(*)`
  proving exactly one send.
- **#228 is a disclosure feature wearing a convenience's clothes.** A mention notifies someone about
  a record; if they cannot read that record, they must not be notified, and the author is told the
  mention did not deliver. Test it **per remark target type**, since readability differs by target.
  Default the notification body to a reference and a short excerpt, not the full remark.
- **#317's alert must not re-fire every sweep.** An alarm that fires hourly is an alarm that gets
  muted. Run the sweep twice in the test.
- **#349 exists because the spend ceiling does not.** The metered-provider policy deliberately has no
  hard ceiling — the owner's explicit call, risk stated. That makes this report the control the
  missing ceiling assumes, not a convenience. It must agree with the two alerts the policy already
  mandates, and a test asserts they agree: two sources for one figure is how a dashboard and an alarm
  end up disagreeing. Cost a message at the rate **in effect when it was sent**, and count an
  uncosted message **separately**, never as zero.

## Registry reminders specific to you

Every new queue needs **TWO** entries in `test/helpers/queue-mocks.ts` — the queue **and** its
`schedule*`. #317 and #346 both add one.

#317 reuses **M43's existing scheduler** rather than adding a second one. T43.3c set that precedent
deliberately.

#349 is a **declared report** in `src/services/reports/definitions/`, following the shape the five
existing definition files use — not a bespoke endpoint.

New models (preferences, tracking events) take the full checklist: `scoped-tables.ts`,
`personal-data.ts`, `retention/policy.ts`, and a **row factory** in
`organization-leakage-matrix.test.ts` if `scopingColumns()` yields them.

Every message you add goes in **both** catalogues, in the **single-brace `{param}` dialect** — the
double-brace form is guarded against and it is what made `main` red on 2026-09-02.

## Start

`/do-milestone M51` — breakdown first, into `docs/milestones/M51-notification-preferences.md`, task
ids `T51.n`. Present the breakdown and wait for approval before writing feature code.
