# Milestone M41 — Notification Channels & Reminders (task breakdown)

> **Status (2026-09-28): SHIPPED.** The milestone is closed on the tracker, 29 of 29 issues closed. The status line below is the one this document carried while the milestone was built.
>
> Status: **APPROVED and briefed, 2026-08-30.** Every open question is answered in
> `## Decisions taken` and folded into the task it affects as a numbered acceptance criterion.
> Ready for a parallel session: `/do-milestone M41`.
>
> Issues #79–#84 are the **product scope** and stay as written. This is the **engineering cut**,
> numbered `T41.<n><letter>`, where `<n>` matches the product-scope task it expands.

## Recap — goal (from → to)

- **From:** an engine whose shape is right and whose reach is one transport.
  `NotificationEvent` → `NotificationEventChannel` → `NotificationTemplate` → `NotificationDelivery`
  with attempts, redacted errors, a unique `dedupeKey` and the rendered locale, all driven by
  `notify()` ([src/services/notifications/notify.ts:285](../../src/services/notifications/notify.ts#L285)).
  But `enum ChannelType` has **exactly one value**, `EMAIL_SMTP`, and it appears on four models; the
  provider registry has **one** implementation; `ChannelMessage` is an email-shaped struct; the
  in-app `UserNotification` is written directly by the case feature and `notify()` cannot reach it;
  a guest has no way to be addressed; and nothing is time-triggered.
- **To:** a channel is a plugin, an event routes to an ordered list of providers with classified
  fallback, the inbox is a channel like any other, a recipient without an account can be told what
  happened, and the four messages that recover revenue send themselves.

**Effort:** L. **Deps:** M10/M11 (the engine and its admin — extended, never replaced), M27 T27.11
(locale-at-send, already in the delivery record). **Needed by:** M38 T38.6 (waitlist dispatch),
M39 (assisted-sale messaging, payment links), M40 T40.1g (claim lifecycle).

## What the Quark precedent actually shows

`Modules/Notifier` is the closest reference and it is unusually direct: it has **six drivers** where
we have one, and its driver list answers two of our five product tasks by existing.

### Take

| Finding                                                                                                                                                                             | Where                                | Why it matters                                                                                                                                                                                                                                                                                                     |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Six drivers behind one abstract contract** — `SmtpDriver`, `SMSDriver`, `<Company>SMSSimpleDriver`, `<Company>SMSPatternedDriver`, `BrowserDriver`, `DatabaseDriver`              | `Resources/NotifyDrivers/`           | The plugin model #79 wants, in production. `BrowserDriver` is web push and `DatabaseDriver` is the in-app inbox — i.e. **the inbox is a driver, not a special case**, which is precisely #81's target state.                                                                                                       |
| 🔑 **Patterned SMS: `pattern_code_<locale>` plus ordered variables, not rendered text.** `getUsedVariables()` exists solely to feed it, and the pattern code is read **per locale** | `<Company>SMSPatternedDriver.php:80` | **The single most important finding in this milestone.** Some transports do not accept a body at all — they accept a provider-side registered template id and positional arguments, and the id differs per language. #79 designs SMS as "plain text with a length budget", which cannot express this. → **T41.1c** |
| **The driver declares its own config** — `configForm()` + `configDefaults()` as part of the abstract contract                                                                       | `Services/NotifyDriver.php:47,56`    | Confirms #79's "config schema, not a free-form blob", and confirms it belongs on the plugin rather than in an admin screen.                                                                                                                                                                                        |
| **`sendMass(Collection $notifiables, Notification)`** on the base driver                                                                                                            | `Services/NotifyDriver.php:80`       | Our provider contract sends one message per call. A paid SMS or push provider has a batch endpoint; per-message HTTP is slower and, for some pricing models, dearer. → **T41.1g**                                                                                                                                  |
| **`AnonymousUser` as a first-class service**                                                                                                                                        | `Services/AnonymousUser.php`         | #82's anonymous recipient is not a workaround — the precedent made it a type, so every driver treats it like any other notifiable.                                                                                                                                                                                 |
| **`notifier_paths(driver, channel)`** — the driver and the channel are separate concepts joined by a row                                                                            | `notifier_paths`                     | Matches our `NotificationChannel.type` + `config`, and confirms that several configured connections of the same kind is the normal case.                                                                                                                                                                           |
| **`notifier_classes(slug, title, group, is_admin)`** — events carry a **group** and an admin flag                                                                                   | `notifier_classes`                   | Our `NotificationEvent` has `audienceUser`/`audienceAdmin` but no grouping. With ~40 events and more coming, an operator screen needs groups. → **IDEA-41.4**                                                                                                                                                      |

### Refuse

| Anti-pattern                                                                                                                                                                                       | Evidence                      | Our rule                                                                                                                                                                              |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 🔴 **The delivery record is a log line.** `notifier_user_notifications` is `user_id, name_full, title, channel, text` with timestamps — no status, no attempts, no error, no locale, no dedupe key | `notifier_user_notifications` | Our `NotificationDelivery` already carries all six. This milestone must **extend** it to new kinds, never introduce a thinner per-kind record beside it.                              |
| 🔴 **`data` as `text`** on the notification row                                                                                                                                                    | `notifier_notifications`      | Ours is `Json`. Keep it, and keep the "small, non-sensitive context, never secrets" rule the model comment already states.                                                            |
| 🔴 **No scheduled-message machinery at all.** The only scheduled cleanup in the whole codebase is `AbandonedChunkedFilesCleanerSchedule` — for _upload chunks_                                     | `Modules/Uploader/Schedules/` | The precedent never built abandoned-cart or expiring-hold reminders. There is nothing to copy for T41.5; it is designed from scratch, which is why it carries the milestone's only L. |

## Entry criteria

- [ ] **Owner gate T41.0a** — which channels this instance actually wants, and which provider behind
      each. SMS carries a per-message cost and a provider contract, and the patterned-vs-free-text
      distinction changes T41.1c's design.
- [ ] M10/M11 in place (they are) — this extends the engine; nothing in it is replaced.
- [ ] Owner approves this breakdown.

## Exit criteria — the milestone DoD

1. A new channel kind is added by registering a plugin, with **no change to the engine's core** —
   proved by adding a test-only kind in a test.
2. Existing SMTP channels, routes, templates and deliveries behave identically, proved by the
   pre-existing notification suite passing unmodified.
3. An event routes to an ordered list, falls back only on **classified** failure, and a hard-down
   provider is bypassed rather than retried on every message.
4. Every user has an inbox fed by `notify()`, and the case feature's direct writes are gone.
5. A recipient without an account can receive a transactional message; anything else needs consent.
6. Four reminders exist, each firing once and each cancelling the moment its reason disappears.
7. Green gate on every commit; no AI trace.

## Task dependency order

```
T41.0a (owner gate: channels and providers)
   │
T41.1a  ChannelType → registry-backed kind
   ├── T41.1b  the plugin contract
   │      ├── T41.1c  per-kind render contracts (incl. non-text)
   │      │      ├── T41.1d  templates per event AND kind
   │      │      │      ├── T41.1e  the SMS provider
   │      │      │      ├── T41.1f  the web-push provider
   │      │      │      └── T41.3a  the inbox as a channel kind
   │      │      │             ├── T41.3b  retire the case-specific paths
   │      │      │             └── T41.3c  the inbox API
   │      │      └── T41.1g  cost, rate and batch awareness
   │      └── T41.2a  route ordering
   │             └── T41.2b  failure classification + fallback
   │                    └── T41.2c  circuit breaker + health
   └── T41.4a  anonymous recipients
          ├── T41.4b  consent for the non-transactional
          └── T41.4c  linking history on registration

T41.5a  reminder definitions + the scheduler
   ├── T41.5b  cancellation when the condition resolves
   ├── T41.5c  quiet hours and frequency caps
   └── T41.5d  the four reminders
```

## Effort roll-up

| Task   | Effort       | Task   | Effort |
| ------ | ------------ | ------ | ------ |
| T41.0a | S (decision) | T41.2c | M      |
| T41.1a | L            | T41.3a | M      |
| T41.1b | M            | T41.3b | M      |
| T41.1c | L            | T41.3c | M      |
| T41.1d | M            | T41.4a | M      |
| T41.1e | M            | T41.4b | M      |
| T41.1f | M            | T41.4c | S      |
| T41.1g | M            | T41.5a | L      |
| T41.2a | M            | T41.5b | M      |
| T41.2b | M            | T41.5c | M      |
|        |              | T41.5d | M      |

**3 L + 16 M + 2 S.** T41.1a–d is the foundation and is worth landing as one merge request before
any provider is written.

---

### T41.0a — Owner gate: which channels, and which providers `effort:S` · deps: none

**Goal / why:** #84's own entry criteria asks it, and the answer changes T41.1c's design rather than
only its schedule. A free-text SMS provider and a pattern-approved one need different render
contracts, and building for the wrong one is rework.

**Personas:** 📊 Product · ⚙️ DevOps · 💰 Finance

**Current state:** one channel exists, SMTP, configured through `NotificationChannel.config` with
secret fields secret-boxed inside the JSON. There is no SMS contract, no push credential, and no
per-message cost anywhere in the system.

**Target state:** a written decision naming the channels in scope, the provider behind each, and for
SMS specifically whether it is **free-text** or **pattern-approved** — because the latter means the
provider holds the templates, keyed per locale, and our `NotificationTemplate` becomes a reference
rather than the content.

**Affected files (likely):** `docs/milestones/commerce-decisions.md`, this document.

**Sub-tasks:**

- [ ] Name the channels in scope and their order.
- [ ] Name the provider per channel and whether a contract exists.
- [ ] For SMS: free-text or pattern-approved, and in which locales.
- [ ] Decide whether web push (T41.1f) is in scope at all.
- [ ] Record the expected per-message cost, which T41.1g's caps are set against.

**Acceptance Criteria (AC):**

1. Given the decision, then T41.1c's render contracts are written against the named providers, not
   against a generic assumption.
2. Given a pattern-approved SMS provider, then T41.1d's template model is rewritten to hold a
   provider-side reference per locale before implementation starts.
3. Given web push out of scope, then T41.1f is marked deferred rather than left ambiguous.
4. Given the per-message cost, then T41.1g's default caps are recorded against it.
5. The channel kinds in scope are email, in-app inbox, SMS and web push (D41.1) — all four build in
   M41; none is deferred.
6. SMS is multi-provider: `ChannelType` gains one member per provider, never a single `SMS` type with
   the provider named inside `config` (D41.2).
7. Exactly one SMS provider is implemented here (Twilio, as the reference). A second must cost one
   provider file and one registry entry — asserted by T41.1e AC11.

**Definition of Done (DoD):**

- [ ] The owner has chosen, in writing
- [ ] T41.1c, T41.1d and T41.1g rewritten against the choice
- [ ] No code written under this task

**Test notes:** none — this task's output is a decision.

**Risks / edge cases:** designing SMS as "email without a subject" is the default assumption and the
precedent shows it is wrong for a whole class of provider. This gate exists to catch that before the
render pipeline is written.

---

### T41.1a — Generalise the channel kind `effort:L` · deps: T41.0a

**Goal / why:** the enum is the constraint. Everything else in #79 is straightforward once a channel
kind is a registry key rather than a database enum value in four places.

**Personas:** 🗄️ Data · 🌐 API

**Current state:** `enum ChannelType { EMAIL_SMTP }`
([prisma/schema.prisma:2707](../../prisma/schema.prisma)) is referenced by `NotificationChannel.type`,
`NotificationEventChannel.channelType`, `NotificationTemplate` and `NotificationDelivery.channelType`.
`providers/types.ts` types the registry against it, and `findDefaultChannel(route.channelType)` in
`notify.ts` resolves against it. Adding a kind today is a migration plus a change in each.

**Target state:** the kind is a **string** validated against the plugin registry at write time, so an
unknown kind fails validation at save rather than at send — the same discipline the order-workflow
effect registry already uses (`defineOrderEffect` refuses unknown keys at save time). Existing rows
migrate to `email_smtp` with no behavioural change.

**Affected files (likely):** `prisma/schema.prisma` + migration,
`src/services/notifications/providers/{registry,types}.ts`, `src/services/notifications/notify.ts`,
`src/services/notifications/{channel,event,template}-admin.service.ts`,
`src/routes/admin/notification-*.routes.ts`, `src/worker.ts`.

**Sub-tasks:**

- [ ] Replace the enum with a validated string on all four models, in one migration.
- [ ] Registry-backed validation at every write point, refusing an unregistered kind.
- [ ] Migrate existing rows to the SMTP kind's key.
- [ ] Keep `isDefault` "one per kind" enforcement working against the new type.
- [ ] Update the admin surfaces to list kinds from the registry rather than the enum.

**Acceptance Criteria (AC):**

1. Given the migration, then the pre-existing notification suite passes **unmodified**.
2. Given an unregistered kind written to a channel, route or template, then it is refused at save
   time with a keyed validation error — never accepted and discovered at send.
3. Given the existing SMTP channels, routes, templates and deliveries, then every one of them reads
   and behaves identically after migration.
4. Given the admin channel screen, then it offers exactly the registered kinds.
5. Given `isDefault`, then at most one default per kind is still enforced.
6. Given a delivery row written before the migration, then it still reads with its kind resolved.
7. Given a channel KIND, then templates, render contracts, consent and quiet hours attach to the kind
   while credentials and delivery attach to the TYPE (D41.2) — a new SMS provider inherits every
   kind-level rule without restating one of them.
8. Given the enum, then every `ChannelType` resolves to exactly one registered provider, asserted by
   a test that walks the generated enum rather than a hand-written list — a member added without a
   provider fails by name at boot, not on the first send.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] The pre-existing suite passes **unmodified**
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC1 is the evidence this was a refactor. AC2 belongs at every write point, so assert
it per surface rather than once.

**Risks / edge cases:** a string kind loses the database's own guarantee, which is why AC2's
save-time validation is not optional. The order-workflow registry is the pattern to copy exactly.

---

### T41.1b — The channel plugin contract `effort:M` · deps: T41.1a

**Goal / why:** what a plugin must declare, so registering one is sufficient and the engine never
needs a branch.

**Personas:** 🌐 API · 🔒 Security · ⚙️ DevOps

**Current state:** `NotificationChannelProvider`
([src/services/notifications/providers/types.ts](../../src/services/notifications/providers/types.ts))
declares `type`, `send(config, message)` and `verify(config)`. It does not declare a config schema —
a provider "owns parsing and decrypting its own config" from untyped JSON — nor which fields are
secret, nor how failures classify. The precedent's abstract driver declares `configForm()` and
`configDefaults()` as part of the contract.

**Target state:** the plugin declares its kind, a **validated config schema with secret fields
marked**, its render contract (T41.1c), its send implementation, and a failure classifier returning
retryable-here / retry-elsewhere / terminal. Secret marking drives secret-boxing automatically rather
than each provider remembering.

**Affected files (likely):** `src/services/notifications/providers/{registry,types}.ts`,
`src/services/notifications/channel-admin.service.ts`, `src/utils/secret-box.ts`.

**Sub-tasks:**

- [ ] Config schema on the plugin, with per-field secret marking.
- [ ] Secret-boxing driven by the schema, not by each provider.
- [ ] Failure taxonomy in the contract, with a default classification.
- [ ] `verify` kept as the admin "test connection" action.
- [ ] The admin channel form generated from the declared schema.

**Acceptance Criteria (AC):**

1. Given a channel's config, then fields marked secret are secret-boxed at rest and **no endpoint
   returns them** — asserted by scanning every channel-admin response payload.
2. Given a config failing its declared schema, then it is refused at save with per-field errors.
3. Given a provider failure, then it classifies into exactly one of the three categories, and an
   unclassified failure defaults to the safest one.
4. Given the admin form, then it is generated from the declared schema — adding a field to a plugin
   changes the form with no route change.
5. Given the SMTP provider migrated onto the contract, then its behaviour is unchanged.
6. Given a thrown provider error, then no secret appears in the message, the log or the delivery row
   — asserted with a config containing a recognisable secret.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared** — credentials for paid third parties
- [ ] Docs + OpenAPI updated; no AI trace

**Test notes:** AC6 is cheap and catches the classic leak: a provider that includes its config in an
error for debugging.

**Risks / edge cases:** "the provider owns parsing its own config" is the current rule and it means
each new provider re-implements secret handling. Moving it into the contract is the point of this
task.

---

### T41.1c — Per-kind render contracts, including non-text channels `effort:L` · deps: T41.1b, T41.0a

**Goal / why:** the hardest design decision in the milestone, and the one the precedent settles.
`ChannelMessage` assumes every channel takes rendered text. A pattern-approved SMS provider does not.

**Personas:** 🌐 API · 🔔 Notifications · 🌍 i18n

**Current state:** `ChannelMessage` is `{ to, subject?, html?, text }` — "channel-agnostic on
purpose", with `text` always present and email extras optional. The render pipeline
(`src/services/notifications/render/`: interpolate, sanitize, validate) is email-shaped throughout.

**Target state:** the render contract is **declared by the plugin**, and the engine renders to it:

- **email** — subject + HTML + text, as today, unchanged.
- **SMS, free-text** — one plain body with a length budget and a documented truncation rule.
- **SMS, pattern-approved** — **no body at all**: a provider-side template reference resolved **per
  locale**, plus an ordered argument list drawn from the event's declared variables.
- **push** — title, body, optional data payload.
- **inbox** — title, body, small JSON data (what `UserNotification` already holds).

Interpolation, sanitisation, locale grouping, dedupe and the delivery record are shared across all of
them; only the shape rendered differs.

**Affected files (likely):** `src/services/notifications/render/`,
`src/services/notifications/providers/types.ts`, `src/services/notifications/notify.ts`,
`src/services/notifications/events/define.ts`.

**Sub-tasks:**

- [ ] Render contract declared per plugin; the engine renders to the declared shape.
- [ ] Free-text SMS budget with a documented, asserted truncation rule.
- [ ] Pattern-approved contract: reference per locale, ordered arguments from the event's declared
      variables, with a mismatch refused at save rather than at send.
- [ ] Push and inbox shapes.
- [ ] Sanitisation applied per shape — HTML rules do not belong on an SMS body.
- [ ] Locale grouping preserved: still one render per locale, not per recipient.

**Acceptance Criteria (AC):**

1. Given an email event, then its rendered output is byte-identical to today's — asserted against the
   existing render tests, unmodified.
2. Given a pattern-approved SMS channel, then the message carries the locale's template reference and
   the ordered arguments, and **no rendered body** is produced.
3. Given a pattern configuration whose argument count does not match the event's declared variables,
   then it is refused at save time naming the mismatch.
4. Given an SMS body over the length budget, then the documented truncation applies and the result is
   asserted — never a provider-side rejection.
5. Given a multi-locale audience, then rendering still happens once per locale, not once per
   recipient.
6. Given a channel kind with no declared render contract, then registration is refused.
7. Given sanitisation, then each shape gets its own rules and an HTML-escaping rule is not applied to
   a plain body.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, AC1 against the unmodified existing render tests
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** AC2 is the whole reason this task is L. Write it before the SMS provider exists, with
a fake pattern plugin.

**Risks / edge cases:** a pattern reference that differs per locale is easy to model as one field and
discover later. The precedent reads `pattern_code_<locale>` — plan for it from the start.

---

### T41.1d — Templates per event and per kind `effort:M` · deps: T41.1c

**Goal / why:** one event's email and its SMS are not the same words. The template must be keyed by
both, with a defined answer for the kind that has no template.

**Personas:** 🔔 Notifications · 🎨 Admin experience · 🌍 i18n

**Current state:** `NotificationTemplate` is keyed by event and `ChannelType`, so the shape is
already close. `resolveTemplateForSend(eventKey, route, locale, defaultLocale)` falls back from the
recipient's locale to the default; a missing template writes a `SKIPPED` delivery with
`error: "no template"` — which is correct behaviour and is worth preserving.

**Target state:** templates keyed by event, kind **and** locale, with a documented fallback chain:
recipient locale → default locale → the event's built-in default → `SKIPPED` with a reason. For a
pattern-approved kind the "template" is the provider reference plus the argument mapping, not
content.

**Affected files (likely):** `prisma/schema.prisma` + migration,
`src/services/notifications/template-admin.service.ts`, `src/services/notifications/notify.ts`,
`src/routes/admin/notification-templates.routes.ts`.

**Sub-tasks:**

- [ ] Template keyed by `(event, kind, locale)`; migrate existing rows.
- [ ] Documented fallback chain, implemented once.
- [ ] Pattern-kind templates hold a reference and an argument mapping.
- [ ] Admin surface: a template per kind, side by side, per locale.
- [ ] The built-in defaults each event declares remain the last resort before skipping.

**Acceptance Criteria (AC):**

1. Given an event with both an email and an SMS template and both routes active, then each channel
   renders its own content and **two** deliveries are recorded.
2. Given a routed kind with no template at any level, then the documented fallback ends in a
   `SKIPPED` delivery carrying the reason — the current behaviour, preserved.
3. Given a recipient locale with no template but a default locale that has one, then the default is
   used and the delivery records the locale actually rendered.
4. Given existing templates, then they migrate to the SMTP kind unchanged and render identically.
5. Given a pattern-kind template, then it holds a reference and mapping rather than body text, and
   the admin surface reflects that.
6. Given an event's built-in defaults, then they still apply for a shop that has customised nothing.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC2 protects existing behaviour that is easy to lose while generalising.

**Risks / edge cases:** the fallback chain must be implemented once. Two copies will diverge, and the
symptom is a message sent in the wrong language.

---

### T41.1e — The SMS provider `effort:M` · deps: T41.1d, T41.0a

**Goal / why:** the first plugin that is not email, which is what proves the abstraction.

**Personas:** 🔔 Notifications · 🔒 Security · 💰 Finance

**Current state:** `smtp.provider.ts` is the only implementation, and it is the model to follow — it
parses and decrypts its own config and never leaks it.

**Target state:** an SMS plugin for the provider T41.0a named, behind a feature flag, with
credentials secret-boxed, the declared render contract from T41.1c, a failure classifier, and a
`verify` that proves the credentials without sending a chargeable message.

**Affected files (likely):** new `src/services/notifications/providers/sms.provider.ts`,
`src/services/notifications/providers/registry.ts`, `src/services/features/`.

**Sub-tasks:**

- [ ] Provider implementation against the declared contract.
- [ ] Credentials secret-boxed; never returned by any endpoint.
- [ ] Failure classification mapped from the provider's own error codes.
- [ ] `verify` that does not send a billable message.
- [ ] Recipient normalisation — a phone number in a documented canonical form.
- [ ] Behind a feature flag, off by default.

**Acceptance Criteria (AC):**

1. Given a configured SMS channel and a routed event, then the message is sent through the provider
   and a delivery is recorded with its kind and locale.
2. Given credentials, then they are secret-boxed and no endpoint returns them — asserted by a payload
   scan.
3. Given the provider's error codes, then each maps to exactly one failure class, with an unknown code
   defaulting to the safest.
4. Given `verify`, then it proves the credentials without sending a chargeable message.
5. Given a malformed recipient number, then it fails as a terminal error, not a retryable one.
6. Given the feature flag off, then the kind is not offered and nothing changes.
7. Given a replayed producer, then exactly one delivery exists — the dedupe guarantee holds for this
   kind too.
8. Given a channel, then it declares an ordered destination match — dialing-code prefixes, with `*`
   as the explicit catch-all — and the send picks the first channel of that kind that accepts the
   destination (D41.2).
9. Given a destination no channel matches and no catch-all, then the send is REFUSED naming the
   prefix; it never falls back to whichever channel is default. Sending a domestic message through an
   international gateway is a delivery failure and a cost, not a fallback.
10. Given two channels whose matches overlap, then order decides and the order is explicit — first
    match wins, and the test asserts it with both orderings.
11. Given provider credentials, then they are secret-box blobs inside `NotificationChannel.config`
    like SMTP's already are; no new environment variable is introduced, so a white-label instance
    provisions its own.
12. Given a SECOND provider added later, then it touches one new provider file and one registry entry
    and no other shared file — verified by adding a stub provider in the test and asserting the
    diff surface, not by assertion in prose.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, the provider itself faked at the HTTP boundary
- [ ] Green gate; 🔒 **security cleared**; docs updated; no AI trace

**Test notes:** never call the real provider in a test. Fake at the HTTP boundary so the classifier is
exercised against real response shapes.

**Risks / edge cases:** AC5 matters commercially — retrying a malformed number across three providers
is the exact scenario #80's classification exists to prevent.

---

### T41.1f — The web-push provider `effort:M` · deps: T41.1d, T41.0a

**Goal / why:** the second non-email plugin, and the one that needs a subscription per device rather
than an address. `BrowserDriver` is the precedent that it belongs in the same abstraction.

**Personas:** 🔔 Notifications · 🔒 Security · 🌐 API

**Current state:** nothing. Recipients are addresses; there is no device or subscription concept.

**Target state:** a push plugin with per-user device subscriptions, VAPID or equivalent credentials
secret-boxed, a title/body/data render contract, and subscription lifecycle handling — a rejected
subscription is removed rather than retried forever.

> If T41.0a puts push out of scope, this task is **deferred** rather than partly built.

**Affected files (likely):** `prisma/schema.prisma` + migration,
new `src/services/notifications/providers/push.provider.ts`,
`src/routes/account/`, `src/services/notifications/notify.ts`.

**Sub-tasks:**

- [ ] Device subscription model, owned by a user, with an endpoint and keys.
- [ ] Register and unregister endpoints, authenticated and rate-limited.
- [ ] Provider credentials secret-boxed.
- [ ] Fan-out to a user's devices as one logical delivery with per-device attempts.
- [ ] Expired or rejected subscriptions pruned automatically.

**Acceptance Criteria (AC):**

1. Given a user with two registered devices, then one notification produces one delivery record with
   an attempt per device.
2. Given a subscription the provider rejects as gone, then it is removed and not retried.
3. Given subscription registration, then it requires authentication, is rate-limited, and a
   subscription cannot be registered against another user.
4. Given credentials, then they are secret-boxed and no endpoint returns them.
5. Given a user with no devices, then the route is skipped with a recorded reason, not an error.
6. Given push out of scope per T41.0a, then this task is recorded as deferred.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared** — device subscriptions are user-linked capabilities
- [ ] Docs + OpenAPI updated; no AI trace

**Test notes:** AC1 is the shape decision — one logical delivery, several attempts — and it must match
the fallback model T41.2b builds.

**Risks / edge cases:** fan-out across devices and fallback across providers are two different
multiplications over the same delivery row. Decide the record shape once, in T41.2b, and make this
task conform.

---

### T41.1g — Cost, rate and batch awareness `effort:M` · deps: T41.1b

**Goal / why:** a paid channel plus an automatic retry is an unbounded spend. The precedent's
`sendMass` also shows that per-message sending is not always the right call.

**Personas:** 💰 Finance · ⚙️ DevOps

**Current state:** the worker retries on failure with no per-kind policy, and `send()` takes exactly
one message. Nothing knows a message costs anything.

**Target state:** per-kind rate limits and retry caps declared by the plugin and enforced by the
worker; an optional batch send a plugin may implement, used when the queue has several messages for
the same channel; and a spend guard that stops a failing paid provider rather than retrying it
indefinitely.

**Affected files (likely):** `src/services/notifications/providers/types.ts`, `src/worker.ts`,
`src/services/notifications/notify.ts`, `src/services/settings/`.

**Sub-tasks:**

- [ ] Per-kind rate limit and retry cap declared on the plugin, overridable by setting.
- [ ] Optional `sendBatch`, used when available and fallen back to `send` when not.
- [ ] A cap on total attempts per channel per window, with an ops alert on breach.
- [ ] Delivery records unaffected by batching — one row per logical notification either way.

**Acceptance Criteria (AC):**

1. Given a paid channel with a retry cap, then a persistently failing message stops at the cap and is
   recorded terminal.
2. Given a channel exceeding its window rate, then further sends queue rather than being dropped, and
   an ops alert fires once.
3. Given a plugin implementing `sendBatch` and several queued messages for it, then they are sent in
   one call and each still gets its own delivery row.
4. Given a plugin without `sendBatch`, then behaviour is unchanged.
5. Given the caps unset, then documented defaults apply.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** AC3's "each still gets its own delivery row" is the property that keeps reporting and
dedupe intact under batching.

**Risks / edge cases:** batching and dedupe interact. A batch that partially fails must not mark every
row in it sent.

---

### T41.2a — Route ordering `effort:M` · deps: T41.1a

**Goal / why:** a primary and its fallbacks, as data an operator can reorder.

**Personas:** 🎨 Admin experience · 🔔 Notifications

**Current state:** `NotificationEventChannel` routes an event to a channel, and `notify()` resolves
either the routed channel or the default for the kind
([notify.ts:184](../../src/services/notifications/notify.ts#L184)). There is no order and no second
choice: a dead or inactive channel writes a `SKIPPED` delivery and stops.

**Target state:** an ordered list per event and kind — primary first, then fallbacks — each an
existing configured channel. A single-route configuration behaves exactly as today.

**Affected files (likely):** `prisma/schema.prisma` + migration,
`src/services/notifications/{event,channel}-admin.service.ts`, `src/services/notifications/notify.ts`,
`src/routes/admin/notification-events.routes.ts`, `src/services/audit/audit.service.ts`.

**Sub-tasks:**

- [ ] Ordering on the route join; migrate existing rows to position zero.
- [ ] Admin reorder endpoint, audited.
- [ ] `notify()` resolves the ordered list rather than a single channel.
- [ ] The existing default-channel fallback preserved as the last resort.

**Acceptance Criteria (AC):**

1. Given existing single-route configurations, then behaviour after migration is identical.
2. Given an ordered list, then the primary is attempted first and the order is stable across reads.
3. Given a routing change, then the next message uses the new order without a restart, and the change
   is audited.
4. Given a route pointing at a deleted channel, then it is skipped and the next is tried, with the
   situation visible.
5. Given no routes at all, then the default channel for the kind is used, exactly as today.
6. Given a route, then destination matching (T41.1e) runs INSIDE the chosen kind, after the route has
   chosen the kind — routing by event and routing by destination are two steps, not one table.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC1 is the regression guard for every existing shop.

**Risks / edge cases:** none large; this is the enabling schema change for T41.2b.

---

### T41.2b — Failure classification and fallback traversal `effort:M` · deps: T41.2a, T41.1b

**Goal / why:** fallback without classification is how one bad address is sent to three providers and
billed three times. The classification **is** the feature.

**Personas:** 🔔 Notifications · 💰 Finance · ⚙️ DevOps

**Current state:** `NotificationDelivery` carries `attempts` and a single redacted `error`. There is
no notion of which channel an attempt used, because there was only ever one.

**Target state:** the delivery stays the single logical unit; attempts beneath it record channel,
outcome and classification. A retry-elsewhere failure moves to the next route; a terminal failure —
rejected recipient, invalid content — does not, and the delivery fails once.

**Affected files (likely):** `prisma/schema.prisma` + migration, `src/worker.ts`,
`src/services/notifications/notify.ts`, `src/services/notifications/providers/types.ts`.

**Sub-tasks:**

- [ ] Attempt records beneath the delivery, carrying channel, classification and redacted error.
- [ ] Traversal in the worker: next route only on retry-elsewhere.
- [ ] Terminal failures stop immediately.
- [ ] The dedupe guarantee preserved across traversal — one logical notification, one delivery row.
- [ ] Operator visibility of the attempt chain.

**Acceptance Criteria (AC):**

1. Given a primary returning a retry-elsewhere failure, then the fallback is used, the delivery
   succeeds, and **both attempts are recorded on the same delivery row**.
2. Given a terminal failure such as a rejected recipient, then no fallback is attempted and the
   delivery fails once — asserted so a paid channel is not billed for a doomed retry.
3. Given a fallback traversal, then exactly one delivery row exists for the logical notification.
4. Given every route exhausted, then the delivery is terminal with the last classification recorded.
5. Given an attempt's error, then it is redacted and contains no credential — asserted with a
   recognisable secret in the config.
6. Given the attempt chain, then an operator can read which channel was tried, in what order, and why
   each failed.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** AC2 is best asserted by counting provider invocations, not by inspecting status.

**Risks / edge cases:** keeping the delivery row as the logical unit with attempts beneath it is what
preserves both dedupe and reporting. Modelling each attempt as its own delivery breaks both.

---

### T41.2c — Circuit breaker and channel health `effort:M` · deps: T41.2b

**Goal / why:** a hard-down provider should be bypassed for a cooldown, not retried on every message —
and an operator should be able to see that it is happening.

**Personas:** ⚙️ DevOps · 🎨 Admin experience

**Current state:** no health signal exists beyond individual delivery rows, and the system dashboard
(`src/services/dashboard/widgets/system.widgets.ts`) has no notification widget.

**Target state:** a breaker per channel opening after a threshold of classified outages, skipping the
channel for a cooldown and closing automatically on a successful probe; recent success rate, last
failure and current breaker state visible to operators and on the dashboard.

**Affected files (likely):** `src/services/notifications/`, `src/worker.ts`,
`src/services/dashboard/widgets/system.widgets.ts`, `src/routes/admin/notification-channels.routes.ts`.

**Sub-tasks:**

- [ ] Breaker state per channel, in Redis or the database — decided for restart behaviour.
- [ ] Threshold and cooldown as settings with documented defaults.
- [ ] Automatic recovery via a probe rather than a timer alone.
- [ ] Health surface: success rate, last failure, breaker state.
- [ ] Dashboard widget; ops alert when a breaker opens.

**Acceptance Criteria (AC):**

1. Given a channel failing repeatedly with outage classifications, then the breaker opens and later
   messages skip it for the cooldown.
2. Given the cooldown elapsed and the provider healthy, then the breaker closes automatically and
   traffic resumes.
3. Given the breaker open on the **only** configured channel, then the delivery is **queued rather
   than lost**, and the situation is visible to an operator.
4. Given terminal failures rather than outages, then the breaker does **not** open — a stream of bad
   addresses is not a provider outage.
5. Given the health surface, then success rate, last failure and breaker state are correct and the
   dashboard widget reflects them.
6. Given a breaker opening, then an ops notification fires once, not per message.
7. Given an open circuit, then the notification TRAVERSES to the next channel in its route rather
   than being dropped (D41.4).
8. Given no reachable channel remains, then the notification is recorded FAILED with the reason and
   surfaces on the ops dashboard — never silently swallowed, and never retried forever against a
   provider that is refusing.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC3 is the one that matters most — losing a password-reset message because a provider
blipped is worse than delaying it.

**Risks / edge cases:** AC4 is the subtle one. Counting every failure toward the breaker means a batch
of invalid recipients takes a healthy provider offline.

---

### T41.3a — The inbox as a channel kind `effort:M` · deps: T41.1d

**Goal / why:** the in-app inbox stops being a feature that writes rows and becomes a destination
`notify()` can route to — which is exactly what the precedent's `DatabaseDriver` is.

**Personas:** 🔔 Notifications · 🌐 API

**Current state:** `UserNotification`
([prisma/schema.prisma:1184](../../prisma/schema.prisma)) is a good model — kind, title, body, small
non-sensitive `data`, `readAt`, indexed on `(userId, readAt, createdAt)` — but it is written directly
by `src/services/case/user-notification.service.ts` with kinds like `case.status_changed`. `notify()`
does not know it exists, so it has no templates, no locale-at-send and no delivery record.

**Target state:** an `inbox` channel kind whose provider writes a `UserNotification`, with the title
and body rendered through the normal template and locale path, and a normal `NotificationDelivery`
recorded. The `kind` becomes the event key, which is already the shape it uses.

**Affected files (likely):** new `src/services/notifications/providers/inbox.provider.ts`,
`src/services/notifications/providers/registry.ts`, `prisma/schema.prisma`,
`src/services/notifications/notify.ts`.

**Sub-tasks:**

- [ ] Inbox provider writing a `UserNotification` from the rendered contract.
- [ ] Recipient resolution to a user id rather than an address, for this kind.
- [ ] Delivery record written as for any other kind.
- [ ] Link the inbox row back to its delivery for support.
- [ ] Keep `data` small and non-sensitive, per the model's existing rule.

**Acceptance Criteria (AC):**

1. Given an order event routed to the inbox kind, then a `UserNotification` exists for the buyer with
   the rendered title and body in their locale.
2. Given the same event, then a `NotificationDelivery` is recorded with the inbox kind, exactly as for
   email.
3. Given a replayed producer, then exactly one inbox row exists — the dedupe guarantee holds.
4. Given a recipient with no user account, then the inbox route is skipped with a recorded reason.
5. Given `data`, then it carries ids and flags only, asserted against a payload containing something
   sensitive.
6. Given an inbox row, then its delivery is reachable from it for support.
7. Given an inbox row, then it is classified `purgeable` in `src/services/retention/policy.ts` with a
   180-day window from creation (D41.3), and the window is a setting.
8. Given an UNREAD inbox row past the window, then it is purged like any other — read state does not
   extend retention, because it would let an unread row live forever, which is the growth the window
   exists to stop.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** AC3 must exercise the real queue, where the dedupe lives.

**Risks / edge cases:** AC5 is a real risk once arbitrary events reach the inbox — an event's context
may contain more than the case feature ever put there.

---

### T41.3b — Retire the case-specific notification paths `effort:M` · deps: T41.3a

**Goal / why:** two paths writing the same table will diverge. #81 names the second one explicitly.

**Personas:** 🗄️ Data · 🌐 API

**Current state:** `src/services/case/user-notification.service.ts` writes `UserNotification`
directly, and `notification-stream.ts` is a second, narrower case-specific path.

**Target state:** the case feature emits notification **events** routed to the inbox kind like
everything else. The direct writers are deleted, not deprecated. Existing rows are untouched.

**Affected files (likely):** `src/services/case/user-notification.service.ts`,
`src/services/case/notification-stream.ts`, `src/services/notifications/events/case.events.ts`,
`src/services/case/`.

**Sub-tasks:**

- [ ] Case notification kinds registered as events with templates and defaults.
- [ ] Case code emits events; direct writes removed.
- [ ] Decide the fate of `notification-stream.ts` — folded in or kept for a reason that is recorded.
- [ ] Existing rows left alone; the reader treats both shapes.

**Acceptance Criteria (AC):**

1. Given a case status change, then the customer's inbox row is identical in title, body and data to
   what the direct writer produced — asserted field by field.
2. Given the codebase after this task, then no path writes `UserNotification` except the inbox
   provider — asserted by inspection and stated in the MR.
3. Given existing rows written by the old path, then they still read correctly in the inbox API.
4. Given case notifications, then they are now owner-editable through the template admin, like every
   other event.
5. Given the stream service, then its fate is recorded with the reasoning either way.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** AC1 is the migration-safety assertion and should compare against a fixture captured
before the change.

**Risks / edge cases:** case notifications are user-visible today. A regression here is immediately
noticed, which is why AC1 compares field by field rather than approximately.

---

### T41.3c — The inbox API `effort:M` · deps: T41.3a

**Goal / why:** the bell icon: list, unread count, mark read, and enough control that it does not
become noise.

**Personas:** 🌐 API · 📊 Product

**Current state:** whatever the case feature exposes, scoped to cases. There is no general inbox
endpoint.

**Target state:** paginated list filtered by read state and event group, an unread count cheap enough
to poll, mark-one and mark-all read, and per-event opt-out for the inbox kind so a user can quiet a
category without losing the important ones.

**Affected files (likely):** `src/routes/account/`, new inbox service,
`src/repositories/user/`, OpenAPI.

**Sub-tasks:**

- [ ] List with pagination and filters, ownership enforced.
- [ ] Unread count served from the existing `(userId, readAt, createdAt)` index.
- [ ] Mark one, mark all.
- [ ] Per-event inbox opt-out, with security events non-optional.
- [ ] Retention: a documented cap on how long inbox rows are kept.

**Acceptance Criteria (AC):**

1. Given a user, then they see only their own notifications — asserted with a second user's id.
2. Given the unread count, then it is served by the existing index — asserted by the query plan.
3. Given mark-all-read, then only that user's rows change and the operation is idempotent.
4. Given a user opting out of an event group for the inbox, then those notifications stop while other
   channels for the same event continue.
5. Given a security-related event, then it cannot be opted out of.
6. Given the retention cap, then older rows are purged and the policy is documented.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; endpoint scenarios + round-trip verification
- [ ] Docs + OpenAPI updated; no AI trace

**Test notes:** AC2 matters because the unread count is the most-polled endpoint the product will
have.

**Risks / edge cases:** AC5 is a security requirement dressed as a preference. A user must not be able
to silence "your password was changed".

---

### T41.4a — Anonymous recipients `effort:M` · deps: T41.1a

**Goal / why:** a guest who bought without registering still needs their confirmation, their shipping
update and their invoice.

**Personas:** 🔔 Notifications · 🔒 Security · 🌍 i18n

**Current state:** recipient resolution assumes a user — `localesForRecipients` resolves via
`findUserLocalesByEmails`, and audiences are `USER` or `ADMIN`. Guest checkout is real (carts by
`cart_token`, orders by `POST /orders/lookup`), so guest orders exist with no notification path of
their own. The precedent made this a type: `Services/AnonymousUser.php`.

**Target state:** an anonymous recipient — an address, a locale carried from the originating request,
and a link back to the originating record — usable wherever a user recipient is. The address always
comes from a **server-side record**, never from a request body, and only events declared
guest-capable may target one.

**Affected files (likely):** `src/services/notifications/notify.ts`,
`src/services/notifications/events/define.ts`, `prisma/schema.prisma` (locale on the order, per M39
T39.1h), `src/services/checkout/checkout.service.ts`.

**Sub-tasks:**

- [ ] Anonymous recipient type carrying address, locale and origin.
- [ ] `guestCapable` on the event definition; a non-guest event targeting one is refused.
- [ ] Locale from the originating record — which requires the order to carry one (M39 T39.1h).
- [ ] Address always read server-side from the origin record.
- [ ] Delivery records identify the recipient as anonymous with its origin.

**Acceptance Criteria (AC):**

1. Given a guest order, then the confirmation reaches the address on the order, in the locale
   recorded on it.
2. Given an event not declared guest-capable, then targeting an anonymous recipient is refused —
   asserted per event.
3. Given any request body containing an address, then it is **never** used as a notification
   recipient — asserted by attempting it.
4. Given an anonymous delivery, then the record identifies it as anonymous and names its origin.
5. Given a guest order with no recorded locale, then the shop default is used and the message still
   renders.
6. Given the guest path, then it cannot be used to send to an arbitrary address — asserted as a
   spam-relay test.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared** — this is the spam-relay surface
- [ ] Docs updated; no AI trace

**Test notes:** AC3 and AC6 are the same concern from two directions and both belong in the suite.

**Risks / edge cases:** an endpoint that sends mail to an address from a request body is a spam relay,
and it is an easy accident. The server-side-origin rule is the whole mitigation.

---

### T41.4b — Consent for anything not strictly transactional `effort:M` · deps: T41.4a

**Goal / why:** a transaction authorises telling someone about that transaction. It authorises nothing
else, and the distinction is a legal one.

**Personas:** 🔒 Security · 📊 Product · 💰 Finance

**Current state:** `NewsletterSubscriber`
([prisma/schema.prisma:510](../../prisma/schema.prisma)) already models consent properly — status,
source, a confirmation token with an expiry, and a **durable hashed unsubscribe token that is not
cleared on use** so re-clicking stays idempotent, plus a `userId` backfilled if the address later
becomes an account. That is the model to reuse, not to reinvent.

**Target state:** every event classified transactional or not. Transactional messages to an anonymous
recipient are permitted by the transaction; anything else requires consent through the newsletter's
existing model. Every non-transactional message carries a working unsubscribe.

**Affected files (likely):** `src/services/notifications/events/define.ts`,
`src/services/newsletter/`, `src/services/notifications/notify.ts`.

**Sub-tasks:**

- [ ] `transactional: boolean` on every event definition — no default, so each is a decision.
- [ ] Consent check before any non-transactional send, via the newsletter model.
- [ ] Unsubscribe link on every non-transactional message, using the durable token.
- [ ] Consent state merged when an address becomes an account.
- [ ] An audit of the existing ~40 events, each classified.

**Acceptance Criteria (AC):**

1. Given every registered event, then it declares `transactional` explicitly — asserted over the whole
   registry, so a new event cannot omit it.
2. Given a non-transactional event and a recipient without consent, then nothing is sent and the
   delivery records why.
3. Given a non-transactional message, then it carries an unsubscribe link, and using it twice is
   idempotent.
4. Given an unsubscribed recipient, then transactional messages still reach them — unsubscribing from
   marketing does not stop an order confirmation.
5. Given an address that later registers, then consent state merges rather than duplicating.
6. Given the audit, then all existing events are classified and the classification is recorded.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, AC1 over the whole registry
- [ ] Green gate; 🔒 **security cleared** — consent is a legal control
- [ ] Docs updated; no AI trace

**Test notes:** AC1 is a registry-wide assertion, which is what stops the next event forgetting.

**Risks / edge cases:** AC4 is the one that goes wrong in practice — a blanket unsubscribe that also
suppresses receipts.

---

### T41.4c — Linking history when an address registers `effort:S` · deps: T41.4b

**Goal / why:** a guest who later creates an account should find their history, not start empty.

**Personas:** 🗄️ Data · 📊 Product

**Current state:** `NewsletterSubscriber.userId` is backfilled on registration, so the pattern exists
for consent. Deliveries carry a recipient string with no link.

**Target state:** on registration, anonymous deliveries and inbox-eligible history for that address
link to the new user, with the same care the newsletter backfill already takes.

**Affected files (likely):** `src/services/auth/`, `src/services/notifications/`,
`src/services/newsletter/`.

**Sub-tasks:**

- [ ] Link anonymous deliveries for a verified address on registration.
- [ ] Only for a **verified** address — an unverified claim must not attach someone else's history.
- [ ] Merge, never duplicate.
- [ ] Idempotent on repeat.

**Acceptance Criteria (AC):**

1. Given a guest with prior deliveries who registers and verifies that address, then the deliveries
   link to the new user.
2. Given an **unverified** address, then nothing links — asserted, because this is the attack.
3. Given the link run twice, then nothing duplicates.
4. Given a linked history, then the user sees it in their inbox where the events are inbox-eligible.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared** — AC2 is an account-takeover-adjacent control
- [ ] Docs updated; no AI trace

**Test notes:** AC2 is the test that matters; write it first.

**Risks / edge cases:** linking on an unverified address lets anyone claim another person's order
history by registering with their email.

---

### T41.5a — Reminder definitions and the scheduler `effort:L` · deps: none

**Goal / why:** the first time-triggered producer in the system. Everything today is reactive, and the
precedent has nothing to copy — this is designed from scratch.

**Personas:** 🔔 Notifications · ⚙️ DevOps · 🗄️ Data

**Current state:** notifications are entirely event-driven; `notify()` fires when something happens.
BullMQ and a worker exist (`src/worker.ts`), and scheduled work already runs for reservation expiry
and content scheduling — so the infrastructure is present and the producer is not.

**Target state:** a reminder defined as data — trigger condition, offset, maximum sends, the event it
dispatches, and an enable flag — with a scheduler that finds due occurrences and enqueues exactly one
job each. The **occurrence** is the unit: a hold, an order, a cart — so idempotency is per occurrence
and per offset, not per run.

**Affected files (likely):** `prisma/schema.prisma` + migration,
new `src/services/notifications/reminders/`, `src/worker.ts`,
`src/services/notifications/notify.ts`.

**Sub-tasks:**

- [ ] Reminder definition model, seeded with the four from T41.5d.
- [ ] Scheduler scanning for due occurrences on a cadence, bounded per run.
- [ ] Idempotency key per `(reminder, occurrence, offset)`.
- [ ] Enqueue through the existing queue; the send path is `notify()` unchanged.
- [ ] A cap per run so a backlog cannot storm.
- [ ] Operator switch per reminder, with configurable offsets.

**Acceptance Criteria (AC):**

1. Given a due occurrence, then exactly one job is enqueued for it at that offset, and re-running the
   scan enqueues nothing further.
2. Given a scan over a large backlog, then it is bounded per run and does not storm — asserted by
   counting enqueues.
3. Given a reminder switched off, then nothing is enqueued for it and existing queued jobs are
   cancelled or become no-ops.
4. Given an offset changed by an operator, then it applies to future occurrences and does not
   retroactively fire for past ones.
5. Given the scheduler failing mid-run, then the next run resumes without duplicating.
6. Given a reminder with several offsets, then each fires once and they are independent.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, AC1 and AC5 against the real queue
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** the dedupe lives in the job id, as it does for `notify()` — exercise the real queue,
not a mock. AC4 is the one that would otherwise send a year of back-reminders on a config change.

**Risks / edge cases:** the failure that hurts is a scan that re-enqueues everything after a
deployment. Keying idempotency on the occurrence rather than the run is the whole defence.

---

### T41.5b — Cancellation when the condition resolves `effort:M` · deps: T41.5a

**Goal / why:** a reminder that fires after the customer already paid is worse than no reminder.

**Personas:** 🔔 Notifications · 📊 Product

**Current state:** nothing to cancel — there are no scheduled messages.

**Target state:** the moment a reminder's reason disappears — the order is paid, the hold converts or
releases, the cart checks out or empties — its pending jobs are cancelled. Cancellation is
**re-checked at send time** as well, because a cancel that races an execution must still not send.

**Affected files (likely):** `src/services/notifications/reminders/`,
`src/services/checkout/checkout.service.ts`, `src/services/cart/reservation.service.ts`,
`src/services/order/workflow/effects.ts`, `src/worker.ts`.

**Sub-tasks:**

- [ ] Cancel on condition resolution, from the paths that resolve it.
- [ ] Re-check the condition at send time — the belt to the cancellation's braces.
- [ ] Record a cancelled reminder rather than deleting it, so the behaviour is explainable.
- [ ] Enumerate the resolving paths and assert each cancels.

**Acceptance Criteria (AC):**

1. Given an unpaid-order reminder pending and the order paid, then no reminder is sent — asserted with
   the payment landing after the job is queued.
2. Given a hold converted to an order, then its expiry reminder does not send.
3. Given a cart checked out, then its abandoned-cart reminder does not send.
4. Given a cancel that races the job's execution, then the send-time re-check prevents the message —
   asserted by cancelling while the job is in flight.
5. Given a cancelled reminder, then it is recorded as cancelled with its reason.
6. Given every resolving path enumerated, then each cancels — asserted per path.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, AC4 under a genuine race
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** AC4 is the assertion that makes the send-time re-check load-bearing rather than
decorative.

**Risks / edge cases:** AC6 rots the same way M39 T39.5b's does. Prefer the send-time re-check as the
guarantee and treat cancellation as an optimisation, so a forgotten path costs a queue entry rather
than a wrong message.

---

### T41.5c — Quiet hours and frequency caps `effort:M` · deps: T41.5a

**Goal / why:** a customer with three expiring holds should not get three messages at 03:00.

**Personas:** 📊 Product · 🔔 Notifications · 🌍 i18n

**Current state:** no notion of time-of-day or per-recipient frequency anywhere.

**Target state:** quiet hours per shop with a documented behaviour at the boundary — defer to the
window's end, never drop — and a per-recipient frequency cap across reminders, with a coalescing rule
so several occurrences become one message where that makes sense.

**Affected files (likely):** `src/services/notifications/reminders/`,
`src/services/settings/`, `src/services/notifications/notify.ts`.

**Sub-tasks:**

- [ ] Quiet hours as a setting, with the recipient's timezone if known and the shop's otherwise.
- [ ] Deferral to the window's end; never dropped.
- [ ] Per-recipient cap across all reminders in a window.
- [ ] Coalescing rule for several occurrences of the same reminder.
- [ ] Document which reminders ignore quiet hours, if any.

**Acceptance Criteria (AC):**

1. Given a reminder due inside quiet hours, then it is deferred to the window's end and still sent.
2. Given a recipient with three expiring holds, then the coalescing rule applies and the documented
   number of messages is sent — asserted at the documented number, not "fewer".
3. Given a recipient at their frequency cap, then further reminders defer rather than drop.
4. Given a recipient with a known timezone, then quiet hours use it; otherwise the shop's.
5. Given quiet hours unset, then behaviour is as if disabled.
6. Given a reminder whose deferral would push it past its own usefulness — an expiry reminder past the
   expiry — then the documented rule applies and it is not sent uselessly.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** AC6 is easy to miss and produces the most confusing possible message — a warning that
something is about to expire, delivered after it did.

**Risks / edge cases:** deferral interacts with usefulness. Some reminders are worthless late and
should be dropped with a recorded reason rather than deferred.

---

### T41.5d — The four reminders `effort:M` · deps: T41.5a, T41.5b, T41.5c

**Goal / why:** the messages themselves — the three highest-value ones the system does not send, plus
the dormant-customer nudge.

**Personas:** 📊 Product · 💰 Finance · 🔔 Notifications

**Current state:** a 48-hour hold expires with no warning; an unpaid order sits until auto-cancel
(`OrderTransition.autoAfterMinutes` exists and is the endpoint of the unpaid sequence); an abandoned
cart is never mentioned; a dormant customer is never contacted.

**Target state:** four seeded reminders — **hold expiring** at a lead time before `Reservation.expiresAt`;
**unpaid order** at offsets after the order enters a pending state, ending before the auto-cancel
point; **abandoned cart** after inactivity on a cart with lines; **dormant customer** after a long
period without an order, classified **non-transactional** and therefore consent-gated by T41.4b.

**Affected files (likely):** `prisma/seed/`, `src/services/notifications/reminders/`,
`src/services/notifications/events/commerce.events.ts`,
`src/services/notifications/events/order.events.ts`.

**Sub-tasks:**

- [ ] Hold-expiring reminder — coordinated with M39 T39.4d so there is **one** implementation, not two.
- [ ] Unpaid-order sequence, its last offset before `autoAfterMinutes`.
- [ ] Abandoned-cart reminder with an inactivity threshold and a guest path (T41.4a).
- [ ] Dormant-customer reminder, marked non-transactional.
- [ ] Events, templates and defaults for each.

**Acceptance Criteria (AC):**

1. Given a hold approaching expiry, then the reminder fires once at the configured lead time in the
   holder's locale — and this is the **same** implementation M39 T39.4d specifies, not a second one.
2. Given an unpaid order, then reminders fire at each configured offset and the last one precedes the
   auto-cancel point.
3. Given an order paid between two offsets, then no further reminder is sent.
4. Given an abandoned guest cart, then the reminder reaches the guest address through T41.4a.
5. Given a dormant customer without marketing consent, then nothing is sent.
6. Given each reminder, then it is individually switchable and its offsets are configurable.
7. Given a cart that is emptied rather than checked out, then no reminder is sent.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC1 is a coordination assertion as much as a behavioural one — if M39 T39.4d lands
first, this task adopts it rather than replacing it.

**Risks / edge cases:** the dormant-customer reminder is marketing wearing a transactional coat.
Classifying it correctly under T41.4b is not a formality.

---

## Notifications sweep (🔔)

This milestone **is** the notification sweep, so the table is what the engine itself must emit about
its own health.

| Trigger                                    | To the customer                      | To ops                                | Task   |
| ------------------------------------------ | ------------------------------------ | ------------------------------------- | ------ |
| A channel's breaker opens                  | —                                    | Channel down, once — not per message  | T41.2c |
| A channel exceeds its rate or spend cap    | —                                    | Cap reached, with the channel named   | T41.1g |
| A delivery fails terminally on every route | —                                    | Undeliverable, with the attempt chain | T41.2b |
| A push subscription is rejected as gone    | —                                    | — (pruned silently; it is routine)    | T41.1f |
| Hold expiring                              | The reminder, in the holder's locale | Optional operator copy (M39 T39.4d)   | T41.5d |
| Unpaid order                               | The reminder sequence                | —                                     | T41.5d |
| Abandoned cart                             | The reminder                         | —                                     | T41.5d |
| Dormant customer                           | Consent-gated nudge                  | —                                     | T41.5d |

**Explicit "no notification" decisions:** a single delivery failure that falls back successfully (it
is in the attempt chain and notifying would be noise); an inbox row being written; a reminder being
cancelled because its condition resolved — which is the good outcome.

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-41.1 — Per-user channel preferences:** deferred by #84 to M34 T34.6. Once the inbox is a
  channel and SMS exists, "email me about orders, SMS me about security" becomes a natural setting ·
  target M34 · effort M.
- **IDEA-41.2 — Delivery receipts and read tracking:** SMS and push both report delivery status
  asynchronously; the attempt record from T41.2b is the right place to land a webhook · target M41
  follow-up · effort M.
- **IDEA-41.3 — Template preview and test send:** an operator editing a template should be able to
  render it against sample context and send one to themselves. The `verify` action is half of it
  already · target M41 follow-up · effort S.
- **IDEA-41.4 — Event groups:** the precedent's `notifier_classes` carries a `group`. With ~40 events
  and more arriving each milestone, the admin screen and the per-user opt-outs both need grouping ·
  target M41 follow-up · effort S.
- **IDEA-41.5 — Realtime inbox push over a socket:** the precedent has a `PusherService`. Once the
  inbox is a channel, delivering it live rather than by polling is the obvious next step, and it makes
  T41.3c's unread-count polling unnecessary · target M43 · effort M.
- **IDEA-41.6 — Digest notifications:** several events for one recipient in a window become one
  message. T41.5c's coalescing is the narrow version of this; the general one is a product feature ·
  target M41 follow-up · effort M.
- **IDEA-41.7 — Notification analytics:** send, delivery, open and click rates per event and channel,
  which is the data that tells an owner whether the reminders in T41.5d are worth their cost · target
  M43 · effort M.
- **IDEA-41.8 — Marketing campaign sender:** explicitly deferred by #84. Segmentation, scheduling and
  A/B are a different product from transactional messaging and should stay separate · target — ·
  effort XL.
- **IDEA-41.9 — Provider cost reporting:** with per-message costs known (T41.0a) and deliveries
  recorded, spend per channel per period is a small report and a real operating concern · target M43 ·
  effort S.
- **IDEA-41.10 — Localised sender identity per channel:** a shop sending in two languages may want a
  different from-name or sender id per locale. The channel config could carry it · target M41
  follow-up · effort S.

## Decisions taken, 2026-08-30

Every open question this document ended with is answered here, and each answer is folded into the
task it affects as a numbered acceptance criterion.

### D41.1 — All three channel kinds are in scope: email, in-app inbox, SMS and web push.

This is T41.0a, decided by the owner on 2026-08-30. The milestone grows from L to XL and gains two
external dependencies; that was the trade taken deliberately.

### D41.2 — SMS is MULTI-PROVIDER from the first line, and a provider is a `ChannelType`, not a config key.

The owner's requirement is that domestic and international providers coexist and that a new one can
be added when its credentials arrive — not that one adapter be swapped later.

The shape is already in the codebase and needs extending rather than inventing. `ChannelType` today
holds `EMAIL_SMTP` — the transport is already part of the type's name, and `providers/registry.ts`
says in its own comment that adding a channel is "one new provider + one entry here". So:

- `ChannelType` gains one member per provider — `SMS_TWILIO`, `SMS_KAVENEGAR`, `WEB_PUSH` — never a
  single `SMS` type with a provider string buried in `config`. A discriminator inside a JSON blob is
  a type the compiler cannot see and the registry cannot exhaustively check.
- T41.1a's **channel KIND** is what groups them: kind `SMS` covers every `SMS_*` type. Templates,
  render contracts, consent and quiet hours all attach to the KIND; credentials and delivery attach
  to the TYPE.
- Credentials live where SMTP's already do: secret-box blobs **inside** `NotificationChannel.config`,
  never new environment variables. A white-label instance provisions its own.

**Routing within a kind is by DESTINATION, and this is the part the existing model does not have.**
`NotificationEventChannel` routes an event to a channel; it cannot say "an Iranian number goes to the
domestic provider and everything else to the international one". So a channel declares an ordered,
data-driven match — a list of dialing-code prefixes, `*` for the catch-all — and the send picks the
first channel of that kind whose match accepts the destination. No match and no catch-all is a
refusal naming the destination's prefix, never a silent fall back to whichever channel is default:
sending an Iranian OTP through an international gateway is a delivery failure and a cost, not a
fallback.

**Only one provider is implemented in M41** — Twilio, as the reference, because its documentation is
the most complete and it exercises every part of the contract. The second is a data row and one
provider file when the owner supplies credentials; T41.1e's exit criterion is that adding it touches
no shared file other than the registry entry.

**Folded into:** T41.0a AC5-AC7, T41.1a AC8-AC9, T41.1e AC7-AC11, T41.2a AC7.

### D41.3 — Inbox rows are purgeable at 180 days, and the classification lives in M37's registry.

They accumulate per user forever otherwise, and the question explicitly belongs with M37 T37.5's
classification — which now exists on `main`, so this is a one-line entry rather than a new mechanism.

`purgeable`, window 180 days, from creation and **regardless of read state**. Read-state would be the
obvious refinement and it is a trap: an unread row would then live forever, which is the exact
unbounded growth the window exists to stop. The window is a setting, so an instance with a
regulatory reason can raise it.

The DELIVERY record is a different question with a different answer, already settled: a delivery is
evidence that something was sent, so it follows whatever `NotificationDelivery` is classified as in
`retention/policy.ts` and must not be conflated with the user-facing row.

**Folded into:** T41.3a AC7-AC8.

### D41.4 — A provider that cannot be reached is a channel-health fact, never a lost notification.

Not an open question in the document, and it becomes one the moment SMS exists: an external provider
is the first dependency in this system that can be down while everything else is up.

T41.2c's circuit breaker opens on classified failures only (T41.2b), and an open circuit **traverses
to the next channel in the route** rather than dropping the notification. A notification with no
reachable channel left is recorded as failed with the reason, and surfaces on the ops dashboard —
never swallowed, and never retried forever against a provider that is refusing.

**Folded into:** T41.2c AC7-AC8.

## Risks & open questions

1. **T41.1a touches four models in one migration, and the engine is load-bearing.** The evidence that
   it was a refactor is the pre-existing notification suite passing **unmodified**. That is a gate.
2. **T41.1c is the design decision that cannot be deferred.** Building SMS as "text with a length
   limit" and discovering the provider needs pattern references is a rewrite of the render pipeline,
   not an addition to it. T41.0a exists to answer it first.
3. **Fallback and device fan-out are two multiplications over one delivery row.** Decide the record
   shape once in T41.2b and make T41.1f conform, or reporting and dedupe both break.
4. **T41.5 has no precedent to lean on.** The reference codebase never built reminders; its only
   scheduled cleanup is for upload chunks. This is the milestone's genuinely novel work and carries
   its own L accordingly.
5. **The hold-expiring reminder is specified twice** — here in T41.5d and in M39 T39.4d. Whichever
   lands first owns it, and the other adopts it. Two implementations of the same message is exactly
   the outcome to avoid.
6. **Open question:** does the owner want SMS at all, and with which provider? The pattern-approved
   question changes T41.1c's design, so this is not a scheduling question.
7. **Open question:** is web push in scope? It is the only task here that adds a user-facing
   registration surface, and it can be cleanly deferred.
8. **Open question:** what is the retention period for inbox rows? They accumulate per user
   indefinitely otherwise, and the answer belongs with M37 T37.5's classification.
