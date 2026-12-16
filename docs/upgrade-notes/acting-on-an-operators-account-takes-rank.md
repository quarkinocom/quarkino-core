---
kind: module
action: none
---

No migration, no setting and no new permission. Four acts of the back office answer differently on
an account that holds a role, and an instance that relied on the old answers should know before it
upgrades. It is the rule deactivation took in this release
(`closing-an-operators-account-takes-rank`), carried to the acts that reach the same end.

**Changing the email or the phone of an account that holds a role, ending its sessions, and erasing
it now take rank.** The operator must outrank every role the account holds (`Role.level`, strictly:
an equal level is refused), on:

- `PATCH /admin/users/{id}/email`;
- `PATCH /admin/users/{id}`, when the request sets another phone or clears it (a request that leaves
  the phone as it is compares nothing);
- `POST /admin/users/{id}/sessions/revoke-all` and `DELETE /admin/users/{id}/sessions/{sessionId}`;
- `DELETE /admin/users/{id}`, and the `delete` bulk action of `users`.

Otherwise the answer is 403 `role.cannot_act_on_role_at_or_above_your_level`, nothing is written,
nobody is notified, and in a batch only that row fails (with the key as its `errorKey`). Until now
`users.edit` was enough to move the owner's address to one's own and sign in as them, and
`users.destroy` to erase them.

What that changes in practice:

- A support role that has been correcting senior operators' addresses or numbers, or signing them
  out, is refused from this release. Either raise the level of that role above the roles it must
  act on, or have a senior do it.
- Two operators of the same level can no longer do any of the four to each other. With the system
  roles as shipped, a `super_admin` (80) is acted on by a `developer` (100) and by nobody else.
- An operator's own account is unaffected on the email, the phone and the sessions; erasing one's
  own account is the 409 it was.
- An account that holds no role is unaffected: a customer's account is anybody's who holds the
  permission, as before.
- The refusal for the last administrator is unchanged.
