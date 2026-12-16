# M41 — Notification Channels & Reminders

Closes #84
Closes #79, Closes #80, Closes #81, Closes #82, Closes #83
Closes #320, Closes #321, Closes #322, Closes #323, Closes #324, Closes #325
Closes #326, Closes #327, Closes #328, Closes #329, Closes #330, Closes #331
Closes #332, Closes #333, Closes #334, Closes #335, Closes #336, Closes #337
Closes #338, Closes #339, Closes #340

---

## What this changes

The notification engine's shape was already right — event → route → template →
delivery, with attempts, a dedupe key and the rendered locale. Its **reach** was
one transport: `ChannelType` had exactly one member, `ChannelMessage` was an
email-shaped struct calling itself channel-agnostic, the in-app inbox was
written by a feature rather than sent to, a guest had no way to be addressed,
and nothing was time-triggered.

Afterwards: a channel is a plugin, an event routes to an ordered list with
classified fallback, the inbox is a channel like any other, a recipient with no
account can be told what happened, and four lifecycle messages send themselves.

## The three decisions that shaped it

### A channel has a KIND and a TYPE, and they are not the same thing (D41.2)

A domestic SMS gateway and an international one are both SMS, with different
credentials, different error codes and different reach. One of them cannot be a
`config` key on the other — a discriminator inside a JSON blob is a type the
compiler cannot see.

- The **TYPE** is a provider (`EMAIL_SMTP`, `SMS_TWILIO`, `WEB_PUSH`, `INBOX`).
  Credentials and delivery attach here. It stays a database enum because the set
  of shipped providers is closed.
- The **KIND** is what the message _is_ (`email`, `sms`, `push`, `inbox`).
  Templates, render contracts, consent and quiet hours attach here, so a second
  gateway inherits every kind-level rule without restating one. It is a
  registry-backed string validated at every write point, because that set grows
  with plugins and an unregistered kind must fail at **save**, not at send.

Routing an event picks the kind; which channel of that kind carries the message
is decided afterwards by an ordered dialing-code match on the channel row. A
destination nothing matches is **refused** naming the prefix — never sent through
whichever channel is default, because an Iranian OTP through an international
gateway is a delivery failure and a per-message cost, not a fallback.

### A pattern-approved gateway does not accept a body at all (T41.1c)

The hardest thing in the milestone and the one the Quark precedent settles. Some
SMS providers take a provider-side template id, registered **per language**, plus
positional arguments. There is no string to put in `text`, and inventing one gets
the message rejected and charged for.

So the plugin declares which render contract it speaks and the engine renders to
it — `email`, `text`, `push`, `inbox` or `pattern`. Interpolation, locale
grouping, dedupe and the delivery record stay shared; only the shape differs. The
email path is untouched and its output is byte-identical: `render.test.ts` is
**unmodified** and passes.

### The classification _is_ the fallback feature (T41.2b)

Fallback without it is how one malformed number is offered to three gateways and
billed three times. A failure classifies `retry_here` / `retry_elsewhere` /
`terminal`; only the middle one advances the route. The unknown case defaults to
`retry_here`, deliberately — an unrecognised error offered to every configured
gateway is an unrecognised error billed by every one of them.

The delivery row stays the **logical unit**, with attempts beneath it. A fallback
traversal across three gateways and a push fan-out to four devices are two
multiplications over one row; modelling either as several deliveries would break
dedupe (the key is unique on the row) and reporting ("how many did we send" would
start counting retries) at the same time.

## Breaking changes

Admin-only, both deliberate, both listed here so nothing is discovered by a client.

| Was                                      | Is                                                                             | Why                                                                                                                                                                                                                 |
| ---------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `…/events/{key}/templates/{channelType}` | `…/templates/{channelKind}`                                                    | Templates key on the kind. An event's SMS wording is the same whichever gateway carries it.                                                                                                                         |
| `…/events/{key}/channels/{channelType}`  | `…/channels/{channelKind}`                                                     | Routing chooses the kind; the gateway is chosen after, by destination.                                                                                                                                              |
| `config.hasPassword`                     | `config.hasPassword` (unchanged) — but the stored key `pass` is now `password` | The masked read is **generated** as `has<Field>` from the plugin's declared schema. Left alone, `pass` would have shipped `hasPass`. The name was what should change, not the generator. Stored blobs are migrated. |
| `GET /me/notifications`                  | still there; `GET /me/inbox` is the general surface                            | The inbox stopped being a case-feature side effect.                                                                                                                                                                 |

## Metered channels: inheriting M45's policy unchanged

SMS and push are the same problem as an external model vendor, so they get the
same controls: a usage ledger with cost per call, a kill switch that is immediate
and global, per-channel rate limits that **queue rather than drop**, and
deliberately **no hard spend ceiling** — the owner chose accounting and alerting,
with the runaway-loop risk put to them in writing. Two alerts, because a
monthly-spend threshold notices a runaway loop only after it has finished being
expensive and the rate anomaly catches it while it is happening.

The ledger is the **attempt row**. A separate cost table would be a second answer
to "what did we spend"; the row that recorded the send is the row that knows what
it cost.

## The circuit breaker lives in the database, not Redis

Its job is to stop hammering a provider that is refusing, and a worker restart is
exactly when a Redis-only breaker forgets — which turns a deploy during an outage
into the whole backlog arriving at the dead gateway at once. Only **outages** open
it: counting terminal failures would let a batch of invalid recipients take a
working gateway offline. An open circuit makes the notification traverse to the
next channel rather than be dropped (D41.4).

## Consent, and the one thing the owner had to decide

`transactional` is now required on every event, with **no default**. `true` would
mean an unclassified event needs no consent — the permissive direction — so a
marketing message added without thought reaches people who never agreed. `false`
would quietly gate a receipt. Neither is safe, and when nobody has decided the
honest behaviour is to refuse to start.

All 70 pre-existing events came out transactional, and none was genuinely
ambiguous. The three that looked borderline: `account.welcome` is triggered by the
account being created; `inventory.back_in_stock` fulfils a request that person
made; `newsletter.confirm` **is** the consent request, so gating it is circular.

**Abandoned-cart went to the owner.** It was very nearly classified transactional
to make the anonymous-recipient path work — which is the permissive-direction
error exactly: it would not have made the sending lawful, only made the system
stop asking. Flagged rather than decided, and the owner ruled: it stays
`transactional: false`, and eligibility is a **recipient** question — a previous
customer under the EU soft opt-in, anybody else only with explicit consent.
`recipientMayReceive()` implements that, and "completed purchase" means
`PAID`/`PARTIALLY_PAID`, never "an order exists" — an abandoned checkout that
created a draft order is the case the rule is about, and reading it as history
would make the rule circular.

## Reminders: the first time-triggered producer in this system

There was nothing to copy — the reference codebase's only scheduled work is an
upload-chunk cleaner. So the design is shaped around the failure that hurts: a
scan that re-enqueues everything after a deployment. The unit of idempotency is
the **occurrence and the offset**, never the run, and the claim is an INSERT
against a unique key rather than a check-then-write (which leaves a window two
schedulers both pass through, and two schedulers is normal the moment there are
two workers).

Cancellation is an **optimisation**; the send-time re-check is the guarantee. A
resolving path nobody remembered to wire then costs a queue entry rather than a
wrong message.

**The hold-expiring reminder adopts M39 T39.4d rather than rebuilding it.** The
breakdown specifies it twice and says whichever lands first owns it; M39 landed
first, and its sweep already has the part that is easy to get wrong — the dedupe
key carries the hold's extension count, so extending a hold opens a new window
with its own notice instead of having the second one swallowed by the first.

All four reminders ship **switched off**. A shop that upgrades has not decided to
start emailing its customers on a timer.

## A behaviour that nearly regressed, kept deliberately

A **bulk** case-status change suppresses the per-customer email — a hundred at
once is the complaint — but used to still write the feed row, because they were
two code paths and the suppression only reached one. Now they are one path, so
`notify()` takes `onlyKinds` and the bulk producer narrows the send to the inbox.
Same outcome for the customer; now it is a decision the producer states rather
than an accident of which code path existed.

## Registries touched

| Registry                               | What                                                                                                                                                                                                                                   |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prisma/schema.prisma` + one migration | 5 new models, appended in one block; `ChannelType` gains 3 members; routes/templates move to the kind. Hand-written and data-preserving — every added column is nullable or defaulted, backfilled, then constrained.                   |
| `personal-data.ts`                     | `NotificationAttempt`, `NotificationChannelHealth`, `NotificationReminder(+Occurrence)`, `PushSubscription`. **`NotificationDelivery` reclassified** — it gained a `userId`, so it became personal data whether or not anyone said so. |
| `retention/policy.ts`                  | `UserNotification` retained → **purgeable, 180 days** (D41.3), from creation and regardless of read state — read-state would let an unread row live forever, which is the growth the window exists to stop.                            |
| `authz/scoped-tables.ts`               | All five new models, global with reasons.                                                                                                                                                                                              |
| `i18n/{en,fa}/notification.ts`         | Keyed errors and the plugin config-field labels. Parity holds.                                                                                                                                                                         |
| `features/platform.features.ts`        | `sms_notifications`, `web_push_notifications` — both off.                                                                                                                                                                              |
| `export-sections.ts` + bundle          | The `notifications` section became an object: inbox, messages sent (a summary — never reconstructed content), and registered browsers (that one exists, never how to reach it).                                                        |

## Pinned counts changed

| Where                                       | Old  | New                                                                                |
| ------------------------------------------- | ---- | ---------------------------------------------------------------------------------- |
| `events/registry.test.ts`                   | 70   | **76** — counted by **executing** the registry, not by adding a delta to a literal |
| `docs/endpoints/input-bounds-baseline.json` | 329  | **314** (down — every new field is bounded, none baselined)                        |
| endpoint inventory                          | 543  | **553**                                                                            |
| `RESERVED_BY_ANOTHER_LANE`                  | `{}` | ids 90–94 reserved for M40; self-cleaning                                          |

New bundles **T30.95** (route ordering) and **T30.96** (inbox + push devices),
both appended as phase 3 and both on the under-floor list with their reasons.

## New dependency

`web-push@3.6.7` (+ `@types/web-push`). RFC 8291 payload encryption and RFC 8292
VAPID signing are a solved problem with a specification and a test suite; the
`tooling` skill's rule is to borrow the algorithm.

## Verified against the broken code

Not just seen green. Each of these was broken, watched to fail with a message
that named the problem, and restored:

- Removing the inbox provider's `data` allow-list lets a customer's name into a
  stored row — the test names the field.
- Making the dedupe key random writes three inbox rows where one belongs.
- Replacing the reminder claim with a check-then-write claims the same
  occurrence on every scan.
- Stubbing out the send-time re-check sends a reminder for an order that was
  paid while the job was in flight.
- Dropping `userId` from the delivery's detach leaves an "erased" delivery still
  pointing at the account — **this one was a live bug, found by writing the test
  rather than by reasoning about the classification.**
- Unregistering a shipped `ChannelType` fails the boot check by name.

## Side-effect sweep

- 🔒 **Security.** Secret-boxing is driven by the plugin's declaration, so a new
  provider cannot forget it. No endpoint returns a secret field — the read serves
  `has<Field>`. Push keys are secret-boxed and never returned. The guest path
  reads its address from the **order**, never from a request body: an endpoint
  that mails a posted address is a spam relay. History linking happens only on a
  **verified** address — linking on an unverified one lets anybody claim another
  person's history. The signed unsubscribe token is compared in constant time.
- 🗄️ **Data.** Five models through all four registries. One reclassification and
  one retention change, both above. The migration backfills before it constrains.
- 🌐 **API.** Two path renames and one config-key rename, tabled above. Ten new
  endpoints, inventoried and bundled. Every new field is bounded.
- 🌍 **i18n.** en/fa parity holds. Nothing user-facing is hardcoded — including
  the generated channel form's field labels. Locale-at-send is unchanged, and
  rendering is still once per locale rather than per recipient.
- 📊 **Product.** Four reminders, all off. The bulk-suppression behaviour is
  preserved rather than silently narrowed.
- 🧪 **QA.** +55 tests. The reminder and inbox suites use the **real** queue,
  because both features' guarantees live in the job id.
- 🎨 **Admin.** The channel form is generated from the plugin schema; route
  ordering is three audited endpoints.
- **Callers.** `notify()`'s option shape gained fields and lost none. Every
  `resolveProvider` caller updated. The four order-notification fixtures now
  assert the anonymous-recipient shape, because those orders are guest orders and
  that is the change.

## Not done, and why

- **T41.5d AC4 — an abandoned-basket reminder reaching a GUEST address** is
  **unmet**, on the coordinator's instruction. The AC as written requires it to
  reach a guest through the anonymous-recipient path, which after the owner's
  decision is lawful only for a guest who consented. Rather than build a
  half-rule that looks like the full one, the eligibility rule is implemented and
  tested (`recipientMayReceive`, including the refusal) and the cart scanner
  addresses only carts belonging to an account. A guest who reached checkout has
  an **order**, which the unpaid-order reminder covers. The coordinator is
  carrying the AC.
- **Soft opt-in's second condition** — an opt-out offered _at the point the
  address was collected_ — is a **finding**, not built. The newsletter's
  double-opt-in covers its own capture; whether the checkout's consent copy meets
  it is a question about that copy, not about this code. Flagged rather than
  invented.
- **IDEA-41.1 … 41.10** remain out of scope.
