---
kind: migration
action: none
---

Three migrations, `20261217110000_push_subscriptions_session` to
`20261217110002_push_subscriptions_session_fk_valid`, add the nullable column `session_id` to
`push_subscriptions` with a foreign key to `refresh_tokens` (added `NOT VALID`, validated in its own
step) and an index built `CONCURRENTLY` (F-064). No existing row is rewritten. A registration made
before the upgrade names no session and is delivered to as before until its owner removes it or
signs out everywhere; one made after belongs to the session that made it and ends with it.
