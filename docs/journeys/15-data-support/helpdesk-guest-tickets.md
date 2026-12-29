# A guest's helpdesk ticket

Somebody without an account asks for help with an address, is emailed a link, and through it reads
and answers that one ticket (#182 C6, `ticketing-technical.md` §5.2). The same link opens a live chat
that was answered after its guest had left (#340).

## Who, and what must be true first

- **A visitor**, no session. The link's token is their only credential.
- The module `helpdesk` is composed and `helpdesk_tickets` is on. The organisation has not switched
  `helpdesk_guest_tickets_enabled` off (on by default; an organisation may override it). A link lasts
  `helpdesk_guest_link_days` (30; the instance's).
- An email channel, for the link to be sent (`helpdesk.ticket_received`, transactional).

## The map

```mermaid
flowchart LR
  form[Help form] --> accepted[202: check your email]
  accepted --> email[Email with /support/t#token]
  email --> ticket[The ticket, by the token]
  ticket --> reply[Reply]
  ticket --> file[Open a file]
  chat[A chat answered while they were away] --> email2[Email with a link, without the words]
  email2 --> ticket
  revoke[Link revoked, expired or replaced] --> dead[401: ask for a new link]
```

## Journeys

### J1. Ask for help without an account

1. They fill name, address, subject and message → `POST /helpdesk/tickets` (optionally with a
   `clientMessageId`) → 202 `{accepted: true}`, whatever the address.
2. The email says the ticket's number and holds `<storefront>/support/t#<token>`, and nothing the
   guest typed: not the subject, not the message, not their name (#183 D3 review: the address is
   unproved, so an acknowledgement carrying the guest's words would make the shop's mail server a
   relay for whatever a stranger writes to whoever they name).
   One address gets at most five such emails a day (acknowledgements and widget transcripts
   together, by a keyed digest of the address, across organisations); past that the ticket still
   opens and no email or link goes out.

**Result.** A conversation naming the address and no account, its first message, a ticket NEW, and
one live link stored as the token's sha256.

**If, and else.**

| What is different                               | Answer                           | What they see      | Next            |
| ----------------------------------------------- | -------------------------------- | ------------------ | --------------- |
| The address has an account                      | 202, the same body               | "Check your email" | The same        |
| The same `clientMessageId` again                | 202; nothing opened or sent      | "Check your email" | The first email |
| Guest tickets switched off                      | 403 `helpdesk.guest_tickets_off` | "Please sign in"   | Sign in         |
| A sixth opening from one address in ten minutes | 429                              | "Try again later"  | Wait            |
| Not an address                                  | 400                              | The field marked   | Fix it          |

**What else changes.** One email to the address the conversation names (never one taken from a
later request). The delivery row records the address and the conversation, not the link. An
agent's answer is emailed to the same address after `helpdesk_email_delay_seconds`, up to three
answers in one email, none for what the guest has read through the link meanwhile. It is its own
event, `helpdesk.reply_waiting_guest` (an account's is `helpdesk.reply_waiting`, with no link), and
it carries a **new link** and its `linkDays` (#182 C10). The new link is inserted before the send
and settled after it: a delivered email's link ends every older one, so after a reply email the
link in the acknowledgement answers 401; an email that went nowhere (a rerun's duplicate of one
already delivered, a skip, a failure) ends only its own link, and the guest's last link keeps
working. This departs from `ticketing-technical.md` line 474, which puts `ticketUrl` on one reply
event for every requester: the core has no account ticket path, and a template has no conditionals.

The ticket has no team, so whoever may assign it is told of it, as of a signed-in requester's
(`helpdesk.unrouted_waiting`, #340).

**From a closed ticket** (#340): the same call with `source: {type: "ticket", id}` and the closed
ticket's token in `X-Helpdesk-Guest` → 202, and the two name each other. The new ticket is in that
ticket's organisation, under its name and address: the ones typed are not used, or a link holder could
tie a stranger's address to the thread. A dead token is 401, another ticket's id 404, a ticket still
open 409 `helpdesk.follow_up_not_closed`.

**Order and time.** The token exists in the email the delivery job renders and nowhere stored.

### J2. Read and answer through the link

**Where they are.** `/support/t#…`: the storefront reads the fragment and sends it as the
`X-Helpdesk-Guest` header (redacted from the log; never a query string).

1. → `GET /helpdesk/guest/tickets/current` → the ticket, `kind: ticket`; or their chat, `kind: chat`,
   with no `number` and no `subject` (#340).
2. → `GET /helpdesk/guest/tickets/current/messages` → its public thread.
3. → `POST /helpdesk/guest/tickets/current/messages` `{body, clientMessageId}` → 201; words only.
4. → `POST /helpdesk/guest/tickets/current/receipts` `{readSeq}`; the last one again every 30 s while
   the page is on screen.
5. → `GET /helpdesk/guest/attachments/{id}/link` → a signed link to a file on their thread. A
   message the team redacts takes its files with it: no longer listed, and a link minted before
   no longer opens.

**If, and else.**

| What is different                                       | Answer                                         | What they see                         | Next                          |
| ------------------------------------------------------- | ---------------------------------------------- | ------------------------------------- | ----------------------------- |
| No token, unknown, revoked, expired                     | 401 `helpdesk.guest_link_invalid`, one body    | "This link no longer opens a request" | Ask the team for a new link   |
| A newer link was sent                                   | 401 on the old one                             | The same                              | Use the new email             |
| A reply email was delivered since                       | 401 on the older links: its link replaced them | The same                              | Use the reply email's link    |
| The conversation became an account's                    | 401                                            | The same                              | Sign in                       |
| A closed ticket                                         | 409                                            | "Closed"                              | Open a new one from it (J1)   |
| A chat that ended within `helpdesk_chat_reopen_minutes` | 201: the chat goes on, in a new session        | The chat again                        | Wait for the answer           |
| A chat past that, or closed                             | 409 `helpdesk.chat_ended`                      | "This chat has ended"                 | Start a new chat, or a ticket |
| Another chat of theirs is still open                    | 409 `helpdesk.chat_already_open`               | "You have another chat open"          | Write there                   |
| The chat's visitor was banned or revoked                | 401, the same body                             | "This link no longer opens a request" | —                             |

**What else changes.** Each use stamps the link's `lastUsedAt`, at most once a minute. A reply is
published to the desk after the commit, as a signed-in requester's is; a guest reads no stream (the
thread topic is a signed-in requester's), and follows the answer by reading the messages.

**Can it be taken back.** The team re-sends the link (J3), which ends the older ones. Erasing an account whose address is **proved** (#182 C12) reaches the guest's
conversations by that address, whatever its case: they are blanked and closed as the account's own,
and after the commit every link to the address is revoked, so a link issued before answers the one 401. An unproved address reaches nothing. A revoked link also closes the file links minted through it.

**How long it lasts.** A guest's ticket that is closed follows `helpdesk_retention_days` from its
close. One left open, answered or not, is purged by the backstop once its last public message is that
old, after the organisation's ops inbox was told 30 days before; any message, the guest's or an
agent's, restarts its clock, and only a close moves it to the closed clock. An answer alone does not
(#182 C12 asked that it would): a ticket answered and never closed would keep the guest's data for ever.

### J3. The team sends a new link

**Where they are.** The guest wrote in some other way (a call, a new form) that their link no longer
opens; an operator has the ticket open at the desk (`helpdesk:work`).

1. → `POST /admin/helpdesk/tickets/{conversationId}/guest-link` → 201 `{ guestLink: { expiresAt } }`
   (#182 C11).
2. The guest is emailed the acknowledgement again (`helpdesk.ticket_received`), with a new link, to
   the address the conversation holds.

**Result.** One new live link. Once the email is accepted, every older link answers 401.

**If, and else.**

| What is different                                | Answer                                  | What the operator sees          | Next                 |
| ------------------------------------------------ | --------------------------------------- | ------------------------------- | -------------------- |
| The ticket is an account's                       | 422 `helpdesk.not_a_guest_ticket`       | "They sign in to read it"       | Tell them to sign in |
| No address on the conversation, or no ticket     | 422 `helpdesk.not_a_guest_ticket`       | No button                       | —                    |
| No email went (no channel, tickets switched off) | 503 `helpdesk.guest_link_not_sent`      | "Not sent; the old link stands" | Try later            |
| Outside their scope                              | 404 `helpdesk.conversation_not_found`   | —                               | —                    |
| Another organisation's (`oversee@all_orgs`)      | 403 `helpdesk.cross_organization_write` | No button                       | —                    |
| The eleventh in ten minutes                      | 429                                     | "Try again later"               | Wait                 |

**What else changes.** `helpdesk.guest_link.reissued` in the organisation's log, with the new link's
expiry and never its token. The address is never one a request names: nothing an operator types can
send a link elsewhere.

**Can it be taken back.** Not the email. The link ends as any other: replaced, expired, or revoked
with the guest's erasure.

## Seen as a product

1. A guest cannot upload a file yet; they reply with words and the team sends files.
2. A guest who later signs up is not joined to their guest ticket: an address typed into a form
   proves nothing. Linking needs a proof the design has not settled.
3. The rendered email, with the link in it, is carried by the delivery job until the job is removed,
   as the email-verification link is.

## Operations told here

| Operation                                                  | Journey | Scenario document                                                                                             |
| ---------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------- |
| `POST /helpdesk/tickets`                                   | J1      | [scenario](../../endpoints/scenarios/helpdesk/POST_helpdesk_tickets.md)                                       |
| `GET /helpdesk/guest/tickets/current`                      | J2      | [scenario](../../endpoints/scenarios/helpdesk/GET_helpdesk_guest_tickets_current.md)                          |
| `GET /helpdesk/guest/tickets/current/messages`             | J2      | [scenario](../../endpoints/scenarios/helpdesk/GET_helpdesk_guest_tickets_current_messages.md)                 |
| `POST /helpdesk/guest/tickets/current/messages`            | J2      | [scenario](../../endpoints/scenarios/helpdesk/POST_helpdesk_guest_tickets_current_messages.md)                |
| `POST /helpdesk/guest/tickets/current/receipts`            | J2      | [scenario](../../endpoints/scenarios/helpdesk/POST_helpdesk_guest_tickets_current_receipts.md)                |
| `GET /helpdesk/guest/attachments/{id}/link`                | J2      | [scenario](../../endpoints/scenarios/helpdesk/GET_helpdesk_guest_attachments_id_link.md)                      |
| `POST /admin/helpdesk/tickets/{conversationId}/guest-link` | J3      | [scenario](../../endpoints/scenarios/admin-helpdesk/POST_admin_helpdesk_tickets_conversationId_guest-link.md) |
