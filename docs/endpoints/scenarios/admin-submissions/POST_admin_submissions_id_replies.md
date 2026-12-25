---
id: POST /admin/submissions/{id}/replies
auth: admin
feature: forms
test: test/endpoint/admin/submissions.test.ts
dependsOn:
  - GET /admin/submissions/{id}
settings: []
i18n: n/a
notes: "An outbound email to a customer, over the instance's identity. Persist, send, then stamp — so a failed send leaves the reply and does not claim to have sent it."
perf:
  notBenchable: "every request sends mail and writes a reply row; a load test would measure the notification path and leave a mailbox full of real replies"
---

# POST /admin/submissions/{id}/replies — replying to a lead

- **Auth:** admin (`submissions.process` ← `submissions:manage`) · **Feature:** `forms`
- **Test:** `test/endpoint/admin/submissions.test.ts`

## This endpoint leaves the building

Everything else on this surface changes a row. This one sends an email to a member of the public,
over the instance's identity, containing text an operator typed. That is what makes its refusals
worth more than its successes, and it is why every negative scenario asserts **that no notification
was attempted**, not merely that the status code was right. A 403 that still sent the mail would be
a 403 nobody could undo.

S6 is the sharpest of them: a reply to another organisation's lead would be this instance emailing a
stranger's customer. It asserts the 404, the absent reply row, and the untouched notifier.

## The ordering is the contract, and AC 1's second clause is met by construction

```
createReply()  →  notify()  →  stampReplyEmailed()  →  setSubmissionRead()
```

Persist first, send second, stamp third. AC 1 asks that "a failed send does not lose the reply", and
that guarantee holds — but **not because of anything this endpoint does**. The real `notify` cannot
fail: its whole body sits inside a try/catch whose comment names the intent, _"the fail-safe
boundary: nothing about delivery ever reaches the caller"_, with each route dispatch wrapped again
so one channel's failure never blocks another. Nothing about delivery can reach this handler, so
nothing about delivery can lose the reply.

S3 therefore pins the **ordering** — the reply is committed before the send is attempted, so no
later refactor may move the write after it — and not a state production can reach. Saying so is the
point: a scenario asserting an unreachable shape is worse than no scenario, because it reads as
coverage of a risk nobody has.

🔴 **The first version of this document got that wrong**, and the scenario beneath it was green for
it: it made the double throw, asserted a 5xx and an unstamped reply, and passed. The double could
throw and the thing it replaced cannot. **A double more capable than the real dependency will prove
a property the system does not have.**

## What the stamp actually means, and where the delivery is read (#915 — fixed)

Because `notify` swallows every delivery failure, the stamp runs on every path — no channel
configured, SMTP refusing, the event disabled, the worker never picking the job up. That was never
the bug. The bug was the **name**: a column called `emailedAt`, on a field called `emailedAt`, told
an operator reading "emailed at 10:03" that the customer had it.

§6.11 took option **B** — rename it to what it records, and read the delivery from the log that owns
it. So the response now carries four things where it carried one:

| field           | means                                                       |
| --------------- | ----------------------------------------------------------- |
| `queuedAt`      | the notifier was handed this reply. Nothing more.           |
| `deliveredAt`   | a provider accepted it, from `NotificationDelivery.sentAt`. |
| `deliveryState` | `queued` · `delivered` · `failed` · `null` (no row at all). |
| `deliveryError` | the redacted reason, on a `failed` state.                   |

The join is `originType`/`originId` — columns that already meant "the record this address was read
from", stamped by `notify({ origin })` and indexed for the reverse lookup. The dedupe key cannot
serve it: the caller's handle is the last of six colon-joined parts, and a leading-wildcard match
cannot use its unique index. Measured on a 200 000-row copy of `notification_deliveries`, that shape
is a 16 ms parallel sequential scan, on an endpoint that renders one submission.

**🔴 A skip is an outcome too.** The first version of the skip-path scenario disabled the route and
asserted conditionally on a `SKIPPED` row appearing. Measured, it produced **zero** rows — a
disabled route makes `notify()` return before writing anything — so the test passed over an empty
set and would have done so for ever. It now switches `enquiries` off for the recipient, which is a
real refusal, and asserts unconditionally.

## 🔴 The double is not proof of an enqueue, and the sibling file did not cover this key

The double counts calls, reads arguments and fails a send. It says nothing about whether BullMQ would
accept the job — which is exactly how BUG-NOTIFY-01 survived a green suite while every enqueue in the
system was being rejected, because a `vi.fn()` takes any options object including an invalid `jobId`.

**This document originally cited `test/integration/notify-real-queue.test.ts` as the real-queue
proof. That was wrong.** That file exercises exactly one event key, `order.confirmation`. The rule is
per-event-key, and for `form.admin_reply` nothing in the repository put BullMQ's validation in the
loop at all — so referencing it was citing coverage that did not exist.

The proof now lives in `test/integration/notify-real-queue-form-reply.test.ts`, which mocks nothing
and drives `replyToSubmission` against a real queue on a real Redis: the job lands, its id is a
64-hex digest carrying no `:` (the shape BUG-NOTIFY-01 violated), the delivery row is addressed to
the captured contact address, and two replies to one lead produce two jobs rather than one collapsed
by dedupe. Not a second writer on that rule — the first.

## The address is the captured one

`notify` is targeted at `submission.contactEmail` — the address frozen on the submission at submit
time, which for a signed-in submitter came from their account and never from the payload. S1 asserts
it. Nothing in this request can redirect where the mail goes, which is the property that stops this
endpoint being an open relay with extra steps.

## Not applicable

`conflict` — replies are an append-only thread; a duplicate is a second reply, not a conflict, and
S2 asserts the append. `ownership` — the axis is the organisation. `list` — not a collection.
`locale` — the reply body is the operator's own words; the surrounding template resolves elsewhere.
`ratelimit` — none on the route, which is defensible for an authenticated back-office write and is
the one thing here an abuse review might revisit.

| #   | Given / When                                         | Then                                                                                                                                         | Class              |
| --- | ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | A reply on a lead                                    | 201; the row persists with the acting admin and a non-null `queuedAt`, and exactly **one** notification goes to the captured contact address | happy · round-trip |
| S1b | A lead whose sender gave only a phone                | 409 `form.reply_needs_an_email`; no reply row and no notification: there is no address to mail                                               | conflict           |
| S2  | A second reply after the first                       | 201; two rows, the thread reads oldest first, and the lead is marked read                                                                    | round-trip         |
| S3  | The notifier throws (which the real one cannot)      | the reply row **exists** — the ordering is pinned, not a reachable failure                                                                   | round-trip         |
| S4  | An empty body, then one over 5000 characters         | 400 naming `body` for both; no reply row and no notification                                                                                 | validation         |
| S5  | An id matching nothing                               | 404, and no notification                                                                                                                     | notfound           |
| S6  | Another organisation's lead                          | 404, no reply row, and no notification                                                                                                       | forbidden          |
| S7  | No credentials, then an admin without the capability | 401 then 403; no reply row and no notification                                                                                               | unauth · forbidden |
| S8  | An actor holding `submissions:manage`                | 201 — `submissions.edit` and `submissions.process` are one grantable capability today, so the two are not separable                          | forbidden          |
| S9  | A reply whose send is never observed                 | 201; `queuedAt` is stamped — the hand-off — and `deliveredAt`/`deliveryState` are **null**, not a tick (#915)                                | round-trip         |
