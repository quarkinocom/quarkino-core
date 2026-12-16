---
id: GET /admin/notifications/deliveries/
auth: admin
feature: "—"
test: test/endpoint/admin/notification-deliveries.test.ts
dependsOn:
  - GET /admin/notifications/events/
settings: []
i18n: n/a
notes: "The delivery log, newest first, by event, channel kind, status, account and date. Addresses masked, no message, instance reach only. Experimental."
---

# GET /admin/notifications/deliveries/ — scenarios

- **Auth:** admin · **Permission:** `notifications.list` · the instance's own reach
- **Test:** `test/endpoint/admin/notification-deliveries.test.ts`

## The instance's outbox, with the person and the message taken out

A delivery has no organisation (it is `global_` in the scope map): the log is everything the instance
sent, to everybody it wrote to. So the read is the instance's, and an operator acting in another
organisation is a 403 naming `notification.delivery_instance_only`, before any row is read and for an id
that exists and one that does not alike (S4, S8).

What is **not** in it matters as much. The message is not stored at all: the rendered text, which may hold
a sign-in code, lives in the queue's job and goes with it, so a log that carried it would make an outbox a
place secrets are read from. The address is masked (`m***@example.com`, `+9891***67`; an account reference
and an erased person's tombstone stay as they are), and so is any address a provider's refusal quotes in
a failure text (S6), since that text is the one place the log could give back what the mask took out. There
is no filter by address: it would be a way to ask whether somebody was written to.

## No resend, and why

A failed delivery cannot be sent again from here. What would be sent is the rendered text, and that is not
kept; re-rendering it from the event would need the producer's variables, which are not kept either, and
for a code or a token the right answer to "send it again" is a new code. Retrying the queue's retained
dead-letter job would put the original text, a code included, back on the wire. That is a decision about
the queue's retention and about which events carry codes, and it is left to its own task.

## Not applicable

- **round-trip**, **conflict**, **notfound**, **ownership**, **ratelimit**, **locale**, **feature-gate** — a
  read with no id and no per-actor scoping.

## Scenarios

| #   | Given / When                                                                                                       | Then                                                                      | Class                     |
| --- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------- | ------------------------- |
| S1  | Two deliveries, an email and an SMS                                                                                | 200, newest first, addresses masked, no message and no error in a row     | `happy` · `list` · `pii`  |
| S2  | `eventKey`, `channelKind`, `status`, `userId`, `isTest`, and a combination                                         | each narrows with the filtered total                                      | `list`                    |
| S3  | Dates, `page=2&pageSize=2`, an undeclared sort, an unknown status, an address filter, `pageSize=500`; an empty log | bounded and paged; 400 naming the parameter; 200 with no rows             | `list` · `validation`     |
| S4  | 🔴 An operator acting in another organisation                                                                      | 403 `notification.delivery_instance_only`; nothing of any row in the body | `ownership` · `forbidden` |
| S5  | No cookie; a garbage token; an admin without notifications                                                         | 401, 401, 403                                                             | `unauth` · `forbidden`    |
