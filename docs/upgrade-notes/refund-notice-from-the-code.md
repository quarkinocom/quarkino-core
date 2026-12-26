---
kind: migration
action: none
---

An instance that ran a build between 1.0.0-rc.3 and this release has `post.notify:order.refunded` stored
on the order workflow's `refund` move. It is taken off: 1.0.0-rc.3 refuses to start on it. The notice is
announced by the code instead, and a notice an operator put on the move stays.
