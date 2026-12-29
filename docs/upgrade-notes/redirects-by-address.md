---
kind: migration
action: none
---

One migration, `20270219090000_redirects_by_address`, lets a redirect rule be of a third kind, `address`:
one rule for every old address of a content type or a vocabulary whose path pattern changed (#304). No row
is rewritten, and no rule is made for a pattern changed before the upgrade. The release before this one
skips such a rule, so after going back the old addresses it covered answer 404 until the upgrade is made
again.
