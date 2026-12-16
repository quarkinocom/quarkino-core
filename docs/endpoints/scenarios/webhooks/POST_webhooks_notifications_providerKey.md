---
id: POST /webhooks/notifications/{providerKey}
auth: machine
feature: "—"
test: test/endpoint/webhooks/notifications.test.ts
dependsOn: []
settings:
  - "NotificationChannel.config.webhookSecret — per channel, secret-boxed, not an env var"
i18n: n/a
notes: "🔴 The one of the four that gets idempotence right: insert and catch, never ask first."
perf:
  notBenchable: "every request must carry a valid HMAC over its own body; a load test measures the signer"
---

# POST /webhooks/notifications/{providerKey} — scenarios

- **Auth:** machine · **Test:** `test/endpoint/webhooks/notifications.test.ts`
- **Bundle AC 5 and AC 6 land here**, and are met.

## 🔴 This is the reference implementation the other three are measured against

`recordReceipt` inserts first and catches the unique violation:

> Deduplicate on the PROVIDER's event id, in the database, by unique constraint and caught violation.
> Check-then-insert is the canonical webhook race and it loses under exactly the concurrency a
> retrying provider produces.

The Stripe surface asks first (#882). `settlePaymentTransaction` decides `changed` with a read
followed by a write (#884). This one does neither, and `test/endpoint/webhooks/notifications.test.ts`
asserts the correct behaviour so the contrast lives in the repository rather than only in two issue
descriptions.

**Where the deeper coverage already is:** `test/integration/notification-receipt-webhook.test.ts`
drives two genuinely concurrent inserts and the sweep directly. This endpoint file is the _endpoint's_
half — what a provider sees, and that it sees the same thing whatever it asks about. Two tests of one
rule disagree the day the rule changes, so the race itself is not re-implemented here.

## 🔴 The endpoint is not an oracle, and that is asserted as a comparison (AC 5)

Every verified callback answers `202 {"accepted":true}` — a known attempt, an unknown attempt, a
duplicate and a payload this provider cannot read, all alike. Anything else makes a signed endpoint a
way to ask **whether we sent a particular message**.

S3 and S4 compare two _actual responses_ — status, body, and headers — rather than checking each
against 202. Two separate expectations that happen to agree pass against a system that answers
differently; a later change adding a reason to one of them has to fail here.

### The headers cannot be compared whole, and the exclusion is by name

AC 5 says "status, headers and body". `x-ratelimit-remaining` decrements on every request, so it
cannot be identical between two of them and says nothing about the attempt. `stableHeaders()`
excludes it, `x-ratelimit-reset` and `date` **by name**, and compares everything else.

The alternative — comparing bodies and calling that "headers" — would be the weaker check wearing the
stronger claim's label. Naming the three volatile headers means a fourth one appearing is a failure
rather than a silent widening.

### And the comparison has to be non-vacuous

S3 also asserts that the two calls really took different paths: one receipt resolved against its
attempt, one still parked. Without that the byte-identity is satisfied by an endpoint that does
nothing at all.

## 🔴 A callback that arrives before its attempt is parked, not dropped (AC 6)

Providers call back before the send transaction commits. A receipt naming an attempt that does not
exist **yet** is written with an `expiresAt` and left unresolved; the sweep places it when the attempt
appears.

S9 asserts the parked receipt reaches **the same state the in-order case reaches** — `receiptState`
of `delivered`, matching S1 — rather than merely that a row was touched. That is what "reaching the
same state" in the criterion means, and the weaker version would pass against a sweep that set some
other value.

S10 is the other half: a receipt still unplaceable after 24 hours is terminal and **left visible**.
Deleting it is how "this integration sends receipts for attempts we never made" stops being available
to whoever is debugging it.

## The four answers before the signature

| Situation                                               | Answer                       |
| ------------------------------------------------------- | ---------------------------- |
| provider does not exist, or does not do receipts        | 404 `unknown_provider`       |
| no active channel of that type carries a webhook secret | 503 `webhook_not_configured` |
| a channel is armed and this signature is not its        | 401 `invalid_signature`      |
| verified                                                | 202 `accepted`               |

S5 asserts the 404 covers both halves of the first row: `EMAIL_SMTP` is a real provider that declares
`receipts: "none"`, and it answers exactly as a made-up key does. The question the endpoint answers
is "does this surface accept callbacks", not "is this a channel type".

The secret lives on the **channel**, secret-boxed, not in an environment variable — an instance may
run two gateway accounts and each signs with its own. `verifiedChannelFor` tries every active channel
of the type, so a channel whose secret cannot be decrypted is skipped rather than being a reason to
refuse a callback another channel can verify.

## An observation, not a defect

The 503/401 branch calls `verifiedChannelFor(providerKey, raw, undefined)` before consulting
`noChannelIsArmed`. That call returns `null` unconditionally — the function's first line is
`if (!provided) return null` — so `armed === null` is always true and the decision rests entirely on
`noChannelIsArmed`. The behaviour is correct; the extra call is a database round trip whose result is
a foregone conclusion, in a branch that reads as though it does something. Recorded here rather than
filed, because nothing is wrong with the answer.

| #   | Given / When                                                 | Then                                                                               | Class              |
| --- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------- | ------------------ |
| S1  | a verified receipt for a known attempt                       | 202; the attempt carries `delivered` and a `receiptAt`; nothing left parked        | happy + round-trip |
| S2  | a verified `undelivered` with an error code                  | 202; the attempt carries the state **and** the code                                | happy              |
| S3  | 🔴 a known attempt, then an unknown one                      | identical status, body and stable headers — **and** the paths really differ (AC 5) | pii                |
| S4  | 🔴 a duplicate, then an unreadable payload                   | both identical to the first answer; the duplicate wrote no second row (AC 5)       | conflict           |
| S5  | an unknown key, then `EMAIL_SMTP` which declares no receipts | 404 both, byte-identical                                                           | notfound           |
| S6  | 🔴 no armed channel vs a forged signature                    | 503 vs 401 — distinguishable, which is AC 2                                        | conflict           |
| S7  | 🔴 a valid signature over a MODIFIED body                    | 401; the attempt is not marked delivered and no receipt is written (AC 1)          | validation         |
| S8  | no signature, an empty one, and a non-hex one                | 401 all three                                                                      | unauth             |
| S9  | 🔴 a receipt arriving BEFORE its attempt, then the sweep     | parked, then applied to **the same state S1 reaches** (AC 6)                       | round-trip         |
| S10 | 🔴 a receipt still unplaceable after the 24-hour window      | expired, not applied, and **still readable** (AC 6)                                | round-trip         |
| S11 | a verified receipt naming another system's attempt           | 202; the local attempt is untouched (AC 4)                                         | notfound           |
| S12 | 🔴 the verifier's source                                     | uses `timingSafeEqual`, never `===` on the digest (AC 1)                           | validation         |

**Not applicable:** `forbidden`, `ownership` (there is no actor — the signature is the whole
authorisation), `list`, `feature-gate`, `locale` (a machine surface with a fixed JSON body),
`ratelimit` (no bespoke ceiling; throttling a gateway's receipts loses delivery state).
