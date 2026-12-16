---
id: POST /admin/notifications/channels/{id}/verify
auth: admin
feature: n/a
test: test/endpoint/admin/notification-channels.test.ts
dependsOn:
  - POST /admin/notifications/channels/
settings: []
i18n: n/a
notes: "🔴 AC 4. The failure body is the provider's own exception message truncated to 200 characters (#917). Two providers behind one endpoint hold opposite postures and only one is safe."
---

# POST /admin/notifications/channels/{id}/verify — the connection test

- **Auth:** admin (`notifications.create` ← `notifications:manage`) · **Feature:** none
- **Test:** `test/endpoint/admin/notification-channels.test.ts`

## The bundle's AC 4

> Verification failure returns the documented error without echoing the provider's raw response.

It does not. `safeError` is `err.message.slice(0, 200)`.

## 🔴 Truncation is not redaction (#917)

`smtpProvider.verify` calls `transporter.verify()` and lets nodemailer's error through untouched,
and nodemailer's authentication failure message is the server's SMTP response verbatim — the part
that names the account is at the front, well inside 200 characters.

The same surface already holds the opposite posture, deliberately, with the reason written down.
`TwilioError` refuses to carry the vendor message at all:

> The vendor's own message never reaches here. An error string can carry a key back, and
> "authenticate failed for AC…" is a credential in a log.

Two providers behind one endpoint, opposite postures, and which one an operator gets depends on
which channel type they were configuring. That is the finding — not that one line is unsanitised,
but that the codebase has already decided this question in one place and not applied it in the other.

S1 asserts the current behaviour, so it goes **red when this is fixed**. That inversion is
deliberate and is noted in the test: a scenario that documents a defect has to fail on the repair,
or it is not measuring the defect. Applying the fix — `safeError` returning a fixed string —
reddens S1 and S2 and nothing else.

S2 pins the 200-character cap. It is real, it bounds the log line, and it is the whole of the
sanitising, which is S1's point stated from the other side.

## Verify sends nothing

S3 asserts the name of the endpoint is true: `{ok: true}`, `provider.send` never called, and no
delivery row. Cheap, and it is the property that separates this route from `/test`.

## 🔴 One grant, six permission names

S7 lives here because this is the route whose permission (`notifications.create`) is least obviously
the same one the list route holds. It drives all six routes with a `notifications:manage` admin and
asserts none answers 403, then drives the same six with an admin holding a different capability and
asserts all six do.

The assertion is **reachability**, not a 200: `/verify` and `/test` answer 200 with `{ok: false}` on
a provider failure, so a scenario keyed on the status alone would keep passing if the gate moved.
The conclusion is that the six-way split reads in the route file and does not exist in the model —
a role stores coarse capabilities, so there is no grant that lists channels without also deleting
them.

## Scenarios

| #   | Class      | Expect                                                       |
| --- | ---------- | ------------------------------------------------------------ |
| S1  | pii 🔴     | 200 — a failure echoes the provider's raw message (#917)     |
| S2  | validation | 200 — a long provider message is truncated to 200 characters |
| S3  | happy      | 200 — verify sends nothing and writes no delivery            |
| S4  | notfound   | 404 — an id that is not a channel                            |
| S5  | forbidden  | 403 — an admin without `notifications:manage`                |
| S6  | unauth     | 401 — no cookie                                              |
| S7  | forbidden  | the six permission names on this surface are one grant       |
