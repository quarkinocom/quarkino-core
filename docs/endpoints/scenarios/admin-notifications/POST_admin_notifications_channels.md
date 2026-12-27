---
id: POST /admin/notifications/channels/
auth: admin
feature: n/a
test: test/endpoint/admin/notification-channels.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "The config error names the offending FIELDS and never echoes a value — the property that keeps a refusal from becoming a way to read a credential back. A type with no registered provider is refused on write rather than discovered on the first send."
---

# POST /admin/notifications/channels/ — creating a config

- **Auth:** admin (`notifications.create` ← `notifications:manage`) · **Feature:** none
- **Test:** `test/endpoint/admin/notification-channels.test.ts`

## Already covered elsewhere

M11 T11.1 proves that the secret is stored as ciphertext and comes back as `hasPassword`, that a
second default of a type demotes the first, and that a duplicate name is a 409. Referenced.

## The refusal that cannot become a read

`buildStoredConfig` collects per-field errors and raises one 400 naming the **fields**:

> Deliberately names the FIELDS and never echoes a value: an error message that quoted the offending
> input would quote a credential.

That is the right rule and it is worth a scenario of its own, because the failure mode is not "a bad
port is accepted" — it is a future maintainer improving the message by quoting what was submitted,
on the day the field that fails is the secret one. S8 asserts the field name is present and both the
submitted secret and the submitted bad value are absent.

## Refused on write, not on the first send

A channel type with no registered provider is a row that cannot deliver anything. Refusing it at
`POST` (S7) rather than storing it means the symptom is a 400 in front of the operator who typed it,
not a `SKIPPED` delivery months later. The same reasoning covers the destination-match prefixes
(S9): a match rule that can never match is a channel that silently never receives traffic.

## Round-trip

S6 reads the row back: `isActive` defaults true, `isDefault` defaults false, `destinationMatch`
persists in order, and the stored password is not the submitted string but decrypts to it. The two
defaults are asserted rather than assumed — a channel that arrived switched off is a config an
operator has to hunt for, and one that arrived default silently demotes theirs.

## Scenarios

| #   | Class              | Expect                                                                                                                            |
| --- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| S6  | happy · round-trip | 201 — what came back is what was stored                                                                                           |
| S7  | validation         | 400 — a channel type with no registered provider                                                                                  |
| S8  | validation · pii   | 400 — names the fields, echoes no value                                                                                           |
| S9  | validation         | 400 — a destination prefix that is neither `*` nor a dialing code                                                                 |
| S10 | validation         | 400 — the body schema refuses a create with no name                                                                               |
| S11 | forbidden          | 403 — an admin without `notifications:manage`, and nothing is written                                                             |
| S12 | unauth             | 401 — no cookie, and nothing is written                                                                                           |
| S13 | happy              | 201 — `INBOX` with `config: {}`: a provider with nothing to configure (#210, `test/integration/inbox-channel-by-install.test.ts`) |
| A2  | validation ✅      | 422 — a create carrying a field the system writes; nothing is made                                                                |

A2 is the M81 review's: a `systemOwned` config field (a bot channel's `webhookSecret` and
`webhookUrl`) is refused by field, `validation.system_owned`, as on
`PATCH /admin/notifications/channels/{id}`, where the rule is told.
`test/endpoint/webhooks/chat-bots.test.ts` holds the case.
