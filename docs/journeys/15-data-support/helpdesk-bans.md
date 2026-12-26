# The helpdesk's visitor bans: who may no longer reach the chat

How an organisation stops a widget visitor who abuses its chat, and, if it chooses, the address the
visitor came from or that address's whole network (#183 D9, livechat-product §12,
ticketing-technical §2.13). A ban is the organisation's own: it reaches its own widgets only, and a
seller of a marketplace bans the visitors of its own chat. The visitor is never told.

## Who, and what must be true first

| Who                             | What they may do                                                                                                                                                                    |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Moderator (`helpdesk:moderate`) | List, ban, lift                                                                                                                                                                     |
| Configurer, agent, overseer     | Nothing here, without `helpdesk:moderate`                                                                                                                                           |
| Another organisation's operator | Nothing: another organisation's ban or visitor is the 404 of a missing one                                                                                                          |
| A banned visitor                | Is answered as an unknown token, or a busy address, is: never "banned"                                                                                                              |
| The system                      | Ends a banned visitor's open realtime connection at its next recheck; purges a ban 30 days after its expiry; never purges a visitor a standing ban names, so retention lifts no ban |

- The `helpdesk` module is composed. The routes take no feature: the module is the switch, as for
  the widgets.
- The visitor is one of the organisation's: a conversation names it (`requesterVisitorId`).

## The map

```mermaid
flowchart TD
  CONV["A conversation names its visitor"] --> BAN["POST /bans"]
  BAN --> STAND["Standing: the visitor, and perhaps its address or /64, refused"]
  STAND -->|"expiresAt passes"| EXP["Expired: listed, refuses nothing"]
  STAND -->|"DELETE /bans/{id}"| GONE["Lifted: gone, the audit log keeps it"]
  EXP -->|"30 days"| PURGED["Purged by retention"]
  STAND -.->|"never"| VPURGE["The visitors' purge"]
```

A ban with no `expiresAt` stands until a moderator lifts it. The visitors' retention, which takes a
visitor 30 days after no conversation names it, spares a visitor a standing ban names (one with no
expiry, or one that expired less than 30 days ago), so the ban, its address and its /64 never end by
themselves. Erasing the visitor still deletes its bans.

## Journeys

### J1. A moderator bans an abusive visitor

**Where they are.** A chat whose requester is a widget visitor, or the desk's Bans page (not the
helpdesk's settings, which `support_lead` does not open), acting in their organisation.

1. They ban the visitor → `POST /admin/helpdesk/bans` with `visitorId`, and optionally `covers`
   (`visitor`, `address`, `bucket`), `reason` and `expiresAt` → 201 `{ ban }`. An `address` or
   `bucket` ban needs an `expiresAt` at most 30 days ahead (the screen offers 1 hour, 1 day, 1 week
   and 30 days): an address is shared, often by thousands behind a carrier's NAT, and moves on. Only
   a visitor's own ban may stand until lifted.
2. They see it listed → `GET /admin/helpdesk/bans` → `{ bans, total, page, pageSize }`, newest first,
   `state=active|expired` and `visitorId` narrowing it.

**Result.** From the next request, every widget call by the visitor is the 401
`helpdesk.visitor_token_invalid` an unknown token gets, word for word; with `address`, so is every
call from the one address the visitor last came from, and with `bucket`, from any address of that
address's IPv6 /64 (an IPv4 address is its own). A new visitor from a covered address is the 429
`helpdesk.visitor_start_limited` a busy address gets. The visitor's open realtime connection ends
at its next recheck. A `jwt` widget's site user is one visitor on all their browsers, so a visitor
ban reaches them all.

**If, and else.**

| What is different                                              | Answer                                                                                    | What the person sees                 | Next                   |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------ | ---------------------- |
| The visitor is another organisation's, or missing              | 404 `helpdesk.visitor_not_found`                                                          | Not found                            | —                      |
| `expiresAt` is not ahead                                       | 422 `helpdesk.ban_invalid`, `details.fields.expiresAt`                                    | The date marked                      | Pick a later one       |
| `address` or `bucket` with no `expiresAt`, or one past 30 days | 422 `helpdesk.ban_invalid`, `details.fields.expiresAt` (`helpdesk.ban_address_needs_end`) | The end marked: an address is shared | Pick 1 hour to 30 days |
| `address` or `bucket`, and the visitor has no digest of it     | 422 `helpdesk.ban_invalid`, `details.fields.covers`                                       | The choice marked                    | Ban the visitor alone  |
| An unknown `covers`, an unknown field                          | 400 `REQUEST_VALIDATION`                                                                  | A client bug                         | —                      |
| No `helpdesk:moderate`                                         | 403                                                                                       | No Bans tab, no Ban action           | Ask for it             |

**What else changes.** `helpdesk.visitor.banned` in the audit log, with the ban's id, what it
covers, its expiry and whether a reason was written; never the reason, the address or a digest.

**Order and time.** Checked on every widget call, uncached: a ban made now refuses the next request.

**Can it be taken back.** Yes: lifted (J2), or it ends by itself at `expiresAt`.

### J2. The moderator lifts a ban

1. They lift it → `DELETE /admin/helpdesk/bans/{id}` → 204.

**Result.** From the next request the visitor and the covered address are answered as any other.

**If, and else.**

| What is different          | Answer                                        | What the person sees | Next   |
| -------------------------- | --------------------------------------------- | -------------------- | ------ |
| Lifted already, or missing | 404 `helpdesk.ban_not_found`                  | Not found            | Reload |
| Another organisation's ban | 404 `helpdesk.ban_not_found`; it still stands | Not found            | —      |

**What else changes.** `helpdesk.visitor.unbanned` with the ban's id and what it covered. The row is
deleted: the audit log is the ban's record from then on.

## Seen as a product

1. **No oracle.** The design's 403 `helpdesk.blocked` (livechat-product §12) would tell the visitor
   they were banned, and let them test addresses until one is not. Instead a banned party gets only
   answers an unbanned visitor also gets: the unknown token's 401 (the widget then starts afresh),
   and the busy address's 429 with a `Retry-After` counted down like a real limit's. The widget's
   configuration (`GET /helpdesk/widgets/{key}`) is not changed by a ban: it reads no token or
   address and is cached for every visitor alike.
2. **No address stored.** A visitor keeps the keyed digests (an HMAC under the instance's address
   key, as an IP block's) of the address it last came from and of that address's /64; a ban copies
   the one it covers. A request is matched by digesting its own address the same way.
3. **A ban does not revoke the token.** It refuses it while it stands, so a lifted or expired ban
   lets the same browser back to its place. An erasure of the visitor deletes its bans with it
   (they are personal data): the erasure revokes the token too, so the browser opens nothing either
   way.
4. **Shared addresses.** `address` and `bucket` ban everybody behind them: an office, a household,
   a mobile carrier's NAT. `visitor` is the default; an expiry is offered, not required.
5. **The limits beside it** (abuse throttling, not a spend ceiling): ten new visitors a minute per
   address or /64, 600 a minute per widget from every address together, and D3's per-visitor and
   per-address counts on every act.
6. A ban by email, by account or from a conversation in one step, and a bulk lift, are not built.
7. A banned visitor's file links already minted keep working until they expire. That is accepted.

## Operations told here

| Operation                          | Journey | Scenario document                                                                     |
| ---------------------------------- | ------- | ------------------------------------------------------------------------------------- |
| `GET /admin/helpdesk/bans`         | J1      | [scenario](../../endpoints/scenarios/admin-helpdesk/GET_admin_helpdesk_bans.md)       |
| `POST /admin/helpdesk/bans`        | J1      | [scenario](../../endpoints/scenarios/admin-helpdesk/POST_admin_helpdesk_bans.md)      |
| `DELETE /admin/helpdesk/bans/{id}` | J2      | [scenario](../../endpoints/scenarios/admin-helpdesk/DELETE_admin_helpdesk_bans_id.md) |
