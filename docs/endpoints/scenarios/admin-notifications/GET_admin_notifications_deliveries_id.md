---
id: GET /admin/notifications/deliveries/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/notification-deliveries.test.ts
dependsOn:
  - GET /admin/notifications/deliveries/
settings: []
i18n: n/a
notes: "One delivery with each try at it (channel, outcome, cost, receipt) and its failure reason, addresses masked. Instance reach only. Experimental."
---

# GET /admin/notifications/deliveries/{id} — scenarios

- **Auth:** admin · **Permission:** `notifications.view` · the instance's own reach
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

- **validation**, **conflict**, **round-trip**, **list**, **ratelimit**, **locale**, **feature-gate**,
  **ownership** beyond the instance rule above — a read of one record.

## Scenarios

| #   | Given / When                                                                         | Then                                                                                          | Class                     |
| --- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- | ------------------------- |
| S6  | A failed delivery with two tries, the address in the failure texts                   | 200; the tries in order; every address in `error` masked, the raw address nowhere in the body | `happy` · `pii`           |
| S7  | A delivery with no tries; an id that names nothing                                   | `attemptLog: []` and `error: null`; 404 in the envelope                                       | `notfound`                |
| S8  | 🔴 Another organisation's operator, for a delivery that exists and one that does not | 403 for both, so the answer discloses nothing                                                 | `ownership` · `forbidden` |
| S9  | No cookie; a garbage token; an admin without notifications                           | 401, 401, 403                                                                                 | `unauth` · `forbidden`    |
