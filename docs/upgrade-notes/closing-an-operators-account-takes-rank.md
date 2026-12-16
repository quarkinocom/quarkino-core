---
kind: module
action: none
---

No migration, no setting and no new permission. Two acts of the back office answer differently, and
an instance that relied on the old answers should know before it upgrades.

**Deactivating or reactivating an account that holds a role now takes rank.** The operator must
outrank every role the account holds (`Role.level`, strictly: an equal level is refused), on
`POST /admin/users/{id}/deactivate`, on `POST /admin/users/{id}/activate` and in the `deactivate`
and `reactivate` bulk actions of `users`. Otherwise the answer is 403
`role.cannot_act_on_role_at_or_above_your_level`, the account's status and sessions are untouched,
and in a batch only that row fails. Until now `users.block` was enough against anybody but the last
administrator, so a support operator could disable the owner of the instance.

What that changes in practice:

- An instance where a lower-ranked operator has been deactivating senior ones on purpose (an
  off-boarding desk, say) is refused from this release. Either raise the level of that operator's
  role above the roles it must act on, or have a senior do it.
- Two operators of the same level can no longer deactivate each other. With the system roles as
  shipped, a `super_admin` (80) is deactivated by a `developer` (100) and by nobody else.
- An account that holds no role is unaffected: a customer's account is deactivated and reactivated
  by anybody holding the permission, as before.
- The refusals for the operator's own account and for the last administrator are unchanged.

**Reactivating an account asks for `users.block` as well as `users.edit`.** Deactivating has asked
for `users.block` all along. Both permissions are reached through `users:manage` and through no
other capability, so no role that could reactivate an account before is refused now; the route's
published `x-permission` still reads `users.edit`. A later release is expected to ask for
`users.block` alone.

A failed row of `POST /admin/bulk/{resource}` now also carries `errorKey`, the key the
single-record route answers with, beside the English `error`.
