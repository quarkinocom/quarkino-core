# Canned replies

The answers a team gives again and again, kept once and sent from the composer (#182 C11, roadmap
P2.13–P2.15): an operator's own, the organisation's, or a team's. A reply names its placeholders
(`{{requester.name}}`, `{{agent.name}}`, `{{conversation.number}}`), filled when it is sent.

## Who, and what must be true first

| Who                               | What they may do                                                           |
| --------------------------------- | -------------------------------------------------------------------------- |
| Agent (`helpdesk:work`)           | Keep their own; use their own, the organisation's and their teams'         |
| Configurer (`helpdesk:configure`) | Write, change and delete the organisation's and every team's; see them all |
| Overseer (`helpdesk:oversee`)     | Read the shared ones; write none                                           |

- Every reply belongs to one organisation, the acting one: an operator of A never sees B's, and a
  shortcut B uses is free in A.
- A personal reply is its owner's alone, a configurer's included.

## The map

```mermaid
flowchart LR
  list[The composer's list] --> pick["/shortcut"]
  pick --> send["POST …/messages with cannedReplyId"]
  send --> filled[The filled text, stored as the message]
  write[Write one] --> list
  change[Change or delete] --> list
```

## Journeys

### J1. Keep a reply, and find it

1. → `POST /admin/helpdesk/canned-replies { shortcut, title, body: { en, fa }, shared?, departmentId? }`
   → 201 `{ cannedReply }`.
2. → `GET /admin/helpdesk/canned-replies?q=…&kind=personal|shared&departmentId=…` → the replies the
   operator may use, each with `editable`.

**If, and else.**

| What is different                                     | Answer                                  | What they see     | Next             |
| ----------------------------------------------------- | --------------------------------------- | ----------------- | ---------------- |
| The shortcut is theirs already, or the organisation's | 409 `helpdesk.canned_shortcut_taken`    | The field marked  | Another shortcut |
| A team on a personal reply                            | 422 `helpdesk.canned_team_needs_shared` | The field marked  | Share it         |
| A team of another organisation, or archived           | 422 `helpdesk.department_inactive`      | The field marked  | Another team     |
| A shared reply without `helpdesk:configure`           | 403                                     | No "share" switch | —                |

**What else changes.** A shared reply's creation is `helpdesk.canned_reply.created` in the
organisation's log; a personal one is the operator's own and is not audited.

### J2. Send one

1. In the composer, `/` and the shortcut: the panel shows the reply in the conversation's language.
2. → `POST /admin/helpdesk/conversations/{id}/messages { body, cannedReplyId, … }`: the server fills
   the placeholders from the conversation (the name the requester gave it, never their account), the
   operator and the ticket's number, and stores the filled text. See
   [helpdesk-desk-writes.md](helpdesk-desk-writes.md) J2.

**If, and else.** A reply the operator may not use (another's own, another team's, another
organisation's, deleted since) is 404 `helpdesk.canned_reply_not_found`; a filled body longer than a
message is 422 `helpdesk.canned_reply_too_long`.

### J3. Change or delete one

1. → `PATCH /admin/helpdesk/canned-replies/{id} { shortcut?, title?, body?, departmentId? }` → 200.
2. → `DELETE /admin/helpdesk/canned-replies/{id}` → 204.

**If, and else.** One the caller does not see is 404 `helpdesk.canned_reply_not_found`; one they see
and may not change (an agent and the organisation's) is 403.

**What else changes.** A shared reply's change is `helpdesk.canned_reply.updated` (what changed, and
the team moved from and to), its deletion `helpdesk.canned_reply.deleted` (its title).

**Can it be taken back.** A deletion, no: write it again. A message sent from it keeps its words.

**How long it lasts.** Until deleted. A team's deletion takes its replies; an operator's erasure
takes their own (the organisation's stay, the author's name dropped).

## Seen as a product

1. A placeholder is filled when a reply is sent from one, not in the list: the panel shows it as
   written, and may preview it with the conversation it has open.
2. Attachments on a canned reply wait for the desk's attachments.
3. When two accounts are merged, the personal replies stay with the account that wrote them: the
   two may each have a `/thanks`, which would collide on one account.

## Operations told here

| Operation                                    | Journey | Scenario document                                                                               |
| -------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------- |
| `GET /admin/helpdesk/canned-replies`         | J1      | [scenario](../../endpoints/scenarios/admin-helpdesk/GET_admin_helpdesk_canned-replies.md)       |
| `POST /admin/helpdesk/canned-replies`        | J1      | [scenario](../../endpoints/scenarios/admin-helpdesk/POST_admin_helpdesk_canned-replies.md)      |
| `PATCH /admin/helpdesk/canned-replies/{id}`  | J3      | [scenario](../../endpoints/scenarios/admin-helpdesk/PATCH_admin_helpdesk_canned-replies_id.md)  |
| `DELETE /admin/helpdesk/canned-replies/{id}` | J3      | [scenario](../../endpoints/scenarios/admin-helpdesk/DELETE_admin_helpdesk_canned-replies_id.md) |
