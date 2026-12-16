---
kind: module
action: none
---

`auth_password_min_length` stays eight by default and can now only be raised: a value under eight,
over 256, or above the saved `auth_password_max_length`, is refused where it is saved
(`settings.value_out_of_bounds`), and a value under eight that reached the row another way is read
as eight. A maximum is refused below the minimum in force. The rule holds every password the policy
accepts, an operator's as a customer's.

An instance that saved a minimum under eight: find it with
`SELECT value FROM settings WHERE key = 'auth_password_min_length'`. From this release it is eight.
Passwords already set are not touched and still sign in; the next one written is held to eight.
