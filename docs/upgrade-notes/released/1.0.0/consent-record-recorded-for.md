---
kind: module
action: none
---

The consent record a module keeps for `kernel.notifications.consent` (`MarketingConsentRecord`) has
a fourth method, `recordedFor(subjects)`: what the record holds for each of a list of accounts, by
user id, in one read. The customer export asks it for its two consent columns, which it used to read
from the newsletter's table itself. An instance that runs the first-party modules needs nothing:
engagement's record implements it.

A module of your own that contributes a strategy to this slot must add the method, or the
composition refuses the strategy at boot. Return an empty map where the record holds nothing for an
account. The point is `experimental`, which is why this arrives in a minor (D-005 §1).
