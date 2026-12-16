---
kind: migration
action: none
---

One migration, `20261012062831_push_devices_by_transport`, adds the value `PUSH_FCM` to the
`channel_type` enum and, on `push_subscriptions`, the column `transport` (`webpush`, by a constant
default with no rewrite) and drops `NOT NULL` from the two key columns, which scans nothing.

Nothing is asked of an instance that upgrades. Every existing device is a browser's and stays one.

What is new (`docs/push-notifications.md`):

- A second push provider, `PUSH_FCM`, which reaches a phone's app through Firebase Cloud Messaging.
- `POST /me/push-devices` also takes `{ token }`, a phone app's registration token.
  `GET /me/push-devices` names each device's `transport`.
- A push channel that has none of a person's devices is passed over, and the route's next channel
  is tried. Before, a person with no browser ended a push delivery at the first channel. An
  instance with one push channel sees one difference: that attempt is recorded as `REFUSED`, where
  it was `FAILED`; the delivery ends failed and terminal either way.
- The feature `web_push_notifications` is labelled for what it gates: browsers and phone apps.
