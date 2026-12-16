---
kind: migration
action: none
---

One migration, `20261011160951_sms_patterns_per_channel`, adds the value `SMS_IPPANEL` to the
`channel_type` enum, the column `sms_form` to `notification_events` (`either`, set by a constant default
with no rewrite, and `pattern` for the one existing event that carries a code), and the table `notification_channel_patterns`.
Nothing is asked of an instance that upgrades, and nothing it sends changes: no existing channel
sends patterns, and a gateway that does not sends text whatever an event's form is.

What is new (`docs/sms-gateways.md`):

- A second SMS gateway, IPPanel, which sends an ordinary text and an approved pattern.
- An event's `smsForm`: `pattern`, `text` or `either`. Every existing event is `either`, except
  the two that carry a code, `auth.otp_code_sms` and `account.phone_change_confirm`, which are
  `pattern`: through a gateway that has patterns a code is sent as one or not at all.
- A pattern is bound per channel, event, audience and language
  (`PUT /admin/notifications/channels/{id}/patterns`).

For a client, a channel's `type` in a response is now any string and not one of four
(`docs/api-versioning.md`).
