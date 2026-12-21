---
id: POST /admin/broadcasts/{id}/send
auth: admin
feature: "—"
permission: broadcasts.process
test: test/endpoint/admin/broadcasts.test.ts
dependsOn:
  - POST /admin/broadcasts/
settings: []
i18n: n/a
notes: "202: the draft is taken and one fan-out job queued; nobody is written to by the request. Idempotency-Key required, fresh step-up required."
---

# POST /admin/broadcasts/{id}/send — scenarios

- **Auth:** admin, `broadcasts.process` (the capability `broadcasts:manage`), and a **fresh step-up**
- **Depends on:** `POST /admin/broadcasts/`
- **Test:** `test/endpoint/admin/broadcasts.test.ts`

The decision to send (M81 T81.17).

## What the request does, and what it leaves to the queue

It checks the draft once more as it stands (audience, channel, content, class), refuses while the
class's notification event is switched off or the kind may not send now, takes the draft out of
`DRAFT` with a write conditional on the status, and puts ONE job on the fan-out's queue, named by
the broadcast. It answers 202 with the broadcast `QUEUED` and `audienceCount`, the audience's size
at that moment. **No delivery exists yet.** Who is written to, in what order and how fast is the
fan-out's, and its tests are `test/integration/broadcasts.test.ts` (a held queue, a killed worker)
and `broadcast-pacing.test.ts` (a real one).

## Three guards against sending twice, each for a different repeat

- **`Idempotency-Key`, required.** A repeat of the same request (a retry, a double click behind a
  slow response) is answered with the first answer and runs nothing. Without the header: 400
  `idempotency.key_required`.
- **The conditional write.** Two different requests at once both read a draft; one write finds
  `status = 'DRAFT'` and the other does not, and is 409 `broadcast.not_a_draft`.
- **The job's id.** A job named `broadcast-<id>` is added once.

And beneath all three the delivery's dedupe key, one per person and broadcast, which is what holds
when a fan-out is run twice.

## A fresh step-up, whatever the role

It writes to every account an audience holds, through a channel that may bill for each. An
unattended browser must not be able to. The other seven routes ask for none; stopping least of all.

## The audit entry is the answer to "who decided, and to whom"

`broadcast.sent` holds the audience's key, its parameters, its count when sent, the channel and
the class. The text is not in it: it is on the broadcast, which is kept.

## The lenses

- **Operator.** `scheduledAt` in the future delays the job to then; the status is `QUEUED`
  meanwhile and it can be cancelled.
- **UX.** A refusal for the kill switch or a class switched off is a 409 here, where the operator
  is, and not two hundred and fifty rows saying `SKIPPED`.
- **Super-admin.** Not organisation-scoped: a broadcast addresses the instance's accounts, and its capability is the instance's.
- **Customer.** Dismissed: no customer reaches it (the 403 row), and what a customer receives is `test/integration/broadcasts.test.ts`.

| #   | Given / When                                                                     | Then                                                                                                                                                                                                     | Class      |
| --- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | a draft, a key and a fresh step-up                                               | 202; the row is `QUEUED` with `sentById` and `queuedAt`; one job `fan-out` named by the broadcast, `delay: 0`; no delivery                                                                               | round-trip |
| S2  | the same request                                                                 | `broadcast.sent` is audited once with the audience's key, parameters and count, the class and the channel                                                                                                | happy      |
| S3  | 🔒 no `Idempotency-Key`                                                          | 400 `idempotency.key_required`; no table changed, nothing queued                                                                                                                                         | validation |
| S4  | 🔒 the same key twice                                                            | 202 twice, the second with `Idempotent-Replayed: true` and the first's body; one job, one audit entry                                                                                                    | conflict   |
| S5  | 🔒 a second send under another key                                               | 409 `broadcast.not_a_draft`; still one job; only the idempotency record is written                                                                                                                       | conflict   |
| S6  | `scheduledAt` an hour ahead                                                      | 202; the job's delay is that hour                                                                                                                                                                        | happy      |
| S7  | class `marketing` with its event switched off                                    | 409 `broadcast.class_switched_off`; still a draft; nothing queued                                                                                                                                        | conflict   |
| S8  | a draft whose audience is no longer declared                                     | 422 `broadcast.audience_unknown`; still a draft; nothing queued                                                                                                                                          | validation |
| S9  | an id nobody has                                                                 | 404 `broadcast.not_found`                                                                                                                                                                                | notfound   |
| S10 | no session; a customer; an operator without the capability, with a fresh step-up | 401; 403; 403; no table changed, nothing queued                                                                                                                                                          | unauth     |
| S11 | 🔒 the capability and NO fresh step-up                                           | 403 `STEP_UP_REQUIRED`; no table changed, nothing queued; with it, 202                                                                                                                                   | forbidden  |
| S12 | the queue refuses the fan-out job (F-238; `test/integration/broadcasts.test.ts`) | 503 `broadcast.queue_unavailable`; the broadcast is a draft again and can be sent again; a broadcast left QUEUED by a crash is given its job by the reminder worker's scan (`broadcast-redrive.test.ts`) | conflict   |

**Not applicable.** `list`: one record. `ownership`, `locale`, `pii`: as the list's document says. `feature-gate`: a kind's feature off, and the kill switch, are 409 (`broadcast.kind_feature_off`, `broadcast.kill_switch`), asserted in `test/integration/broadcasts.test.ts`. `ratelimit`: the back office's tier. Two sends that have BOTH read the draft before either writes are forced, not raced, in the integration test.
