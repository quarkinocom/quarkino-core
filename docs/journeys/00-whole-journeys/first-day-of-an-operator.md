# The first day of a new operator

From "you start on Saturday" to a person at a screen that shows their work and nothing else. Three people
take part, and the system carries only half of what passes between them.

## Who, and what must be true first

- **The inviter**: may invite to the organisation (`organizations` permissions).
- **The role giver**: may change accounts' roles; cannot give a power they do not hold
  ([roles of a person](../02-people/roles-of-a-person.md) J2). Often the same person, and the system does
  not make them so.
- **The new operator**: an address they can read, a phone with an authenticator or a passkey.
- The mail channel works. The role exists ([roles](../03-governance/roles.md)).

## The walk in one picture

```mermaid
sequenceDiagram
  participant G as Role giver
  participant A as API
  participant W as Worker
  participant I as Inbox
  participant N as New operator
  G->>A: "POST /admin/organizations/{id}/invitations"
  A->>W: organization.invitation_sent
  W->>I: the link, seven days
  N->>I: opens it
  N->>A: sign in or sign up as a customer
  N->>A: "POST /me/organizations/invitations/{token}/accept"
  A->>W: organization.invitation_accepted
  W-->>G: the inviter is told
  G->>A: "PATCH /admin/users/{id}/role (ADMIN, a password)"
  G->>A: "PUT /admin/users/{id}/roles"
  Note over G,N: the password travels outside the system
  N->>A: "POST /admin/auth/login"
  A-->>N: passwordChangeRequired
  N->>A: "PATCH /admin/auth/me"
  N->>A: second step, then GET /admin/auth/me
  N->>A: "menu, dashboard, saved view"
```

## The walk

1. **Invited.** In the organisation's members tab: `POST /admin/organizations/{id}/invitations`. The mail's
   link lives seven days ([members and invitations](../03-governance/organization-members-and-invitations.md) J1).
   The list shows `PENDING`.
2. **An account.** The newcomer opens the link and is asked who they are: they [sign in](../01-access/signing-in.md)
   or [become an account by a code](../01-access/signing-in.md) J3. The invitation is for the address it
   was sent to; signed in as somebody else, or by a telephone without an email, they get 404 as for a wrong link, and must sign out first.
3. **Accepted.** `POST /me/organizations/invitations/{token}/accept` (the same file, J3). They are a
   member now, and **still a customer**: the panel does not open for them.
4. **Raised.** The role giver finds them ([find a person](../02-people/find-and-open-a-person.md)), sends
   `PATCH /admin/users/{id}/role` with `ADMIN` and a password they thought up, then
   `PUT /admin/users/{id}/roles` with the list of role ids. A fresh step-up may be asked for.
   The full list is replaced each time: leave one out and it is taken away.
5. **The password is told.** By voice, or by a vault. No message goes out about the rise, the roles or
   the password. The screen should say so and offer to copy it once.
6. **First sign-in.** `POST /admin/auth/login`. The answer says `passwordChangeRequired`; every other call
   is refused until `PATCH /admin/auth/me` has set their own
   ([administrator access](../01-access/administrator-access.md) J1, J2).
7. **Second step.** `POST /me/security/2fa/setup`, then `POST /me/security/2fa/enable` with a code from the app, or a passkey
   ([second step](../01-access/second-step.md), [passkeys](../01-access/passkeys.md)); the recovery codes
   are shown once ([authenticator and recovery](../01-access/authenticator-and-recovery.md)). The policy is per role; when it says "required", the panel leads them here first ([administrator access](../01-access/administrator-access.md)); otherwise it is their own decision.
8. **Who am I here.** `GET /admin/auth/me` gives capabilities and organisations, `GET /admin/navigation/`
   the menu that follows from them ([panel shell](../04-instance/panel-shell.md) J1). With several
   organisations they choose which one they act in.
9. **The dashboard.** `GET /admin/dashboard/`, then move and hide widgets, `PUT /admin/dashboard/layout`
   ([dashboard](../04-instance/dashboard.md)). A widget needs the permission of what it counts: a small
   role sees a short dashboard, and that is correct.
10. **A saved view.** In the list they will live in, four filters, "Save view":
    `POST /admin/saved-views/` with `isDefault` ([saved views](../03-governance/saved-views.md) J1).
    Views shared with their role are there already.
11. **Their own page.** Language, notification preferences, push on this browser
    ([preferences](../14-messaging/preferences-and-opt-out.md), [push devices](../14-messaging/push-devices.md)).
12. **The first refusal.** A button answers 403. "Why?" →
    [permissions and denials](../03-governance/permissions-and-denials.md) names the capability. They send
    that name to the role giver instead of "it does not work".

## Decision points

- **Which role.** A role holds capabilities **and** grants over content types; a writer without a content
  grant sees an empty list, not a refusal.
- **Instance or organisation.** The role inside an organisation is the membership's and comes with the invitation; the account's roles are given apart. Screens that speak for the instance (the delivery log among them) stay closed to somebody who acts in an organisation.
- **Force the second step?** A policy per role; while one demands it, the feature cannot be switched off
  (409 `feature.two_factor_required_by_policy`, src/services/features/feature-flags.service.ts:114).

## Where it breaks off, and how it is picked up

| Where                                                                  | What is left                   | How to go on                                                                                    |
| ---------------------------------------------------------------------- | ------------------------------ | ----------------------------------------------------------------------------------------------- |
| The invitation lapsed, was withdrawn, or the organisation is suspended | 410 with the reason            | Invite again                                                                                    |
| The mail did not come                                                  | `PENDING`                      | [Delivery log](../14-messaging/delivery-log-and-tracking.md) J1, then withdraw and invite again |
| Member but never raised                                                | A customer with a membership   | Nothing reminds anybody. The members list shows them                                            |
| Raised without a role                                                  | An operator with an empty menu | `PUT /admin/users/{id}/roles`                                                                   |
| The password was lost before the first sign-in                         | Nobody can enter               | [Lost password](../01-access/administrator-access.md) J4: a link by mail, 30 minutes            |
| Second step lost on the first day                                      | A locked account               | Recovery code, or an operator's reset ([second step](../01-access/second-step.md))              |
| Roles changed while they work                                          | Their menu is old              | Reload; the server refuses at once, whatever the menu shows                                     |

## What other people see at the same moment

- **The inviter** gets mail when it is accepted. **Nobody** gets any when roles are given.
- **Operations** get `admin.login.succeeded` for each sign-in, if that event's route is on
  ([events and routing](../14-messaging/events-and-routing.md)).
- **An auditor** sees the role change of the account; the invitation, the acceptance and the change of a
  membership are not audit rows ([members and invitations](../03-governance/organization-members-and-invitations.md)).

## Hand-overs

Inviter → newcomer (mail); newcomer → role giver (**nothing**: the acceptance mail goes to the inviter);
role giver → newcomer (password, outside); newcomer → role giver (the name of the missing capability).

## Seen as a product

1. **Two acts that look like one.** "Invite a colleague" and "make an operator" are different operations
   with different permissions and no link between them. An invitation that carried the role would remove
   steps 4 and 5.
2. A password thought up by a manager is the weakest moment of the walk. A one-time link for the first
   password exists for a lost one; it could serve here.
3. The walk leaves no trace an auditor can follow from the invitation to the first sign-in.
