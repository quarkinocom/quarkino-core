---
kind: module
action: none
---

A notification channel's rate (`limits.ratePerWindow` over `limits.windowSeconds`, or the
operator's setting) is now held by a reservation in Redis before each send, not by counting the
channel's attempts in the database (#1451). Under load a window could carry up to the delivery
worker's concurrency over the rate; it now carries the rate. Nothing is asked of an instance that
upgrades: the store is the one its queues already use. While Redis cannot be asked, the worker
counts in the database as before and says so once in its log.
