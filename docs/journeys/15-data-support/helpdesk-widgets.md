# The helpdesk's chat widgets: what a site embeds, and who is on the other side

How an organisation sets up the chat a site embeds: its look and texts, the sites that may embed
it, the teams it offers and how its visitors are known (#183 D2, livechat-technical §2.2–2.4, §3.2).
Each seller organisation of a marketplace has its own widgets, so its chats are its own. The routes
a widget page itself calls arrive with the widget's API (D3); what they stand on is told here, in
"Seen as a product".

## Who, and what must be true first

| Who                               | What they may do                                                                    |
| --------------------------------- | ----------------------------------------------------------------------------------- |
| Configurer (`helpdesk:configure`) | List, read, create, change, switch off and on, revoke; make the signing secret      |
| Agent, overseer                   | Nothing here: working or overseeing the desk is not configuring it                  |
| Another organisation's operator   | Nothing: another organisation's widget is the 404 of a missing one, overseer or not |
| The system                        | Ends a visitor's connection at the next recheck once its widget is off or revoked   |

- The `helpdesk` module is composed. The routes take no feature: the module is the switch, as for
  the rest of the desk.
- Making the signing secret needs a fresh step-up.
- The setting `helpdesk_link_visitor_on_sign_in` (on, per organisation) says whether a visitor who
  signs in on an `instance_session` widget is linked to their account.

## The map

```mermaid
flowchart TD
  NEW["POST /widgets"] --> ACT["Active"]
  ACT -->|"PATCH isActive false"| OFF["Inactive: its key answers as unknown"]
  OFF -->|"PATCH isActive true"| ACT
  ACT -->|"DELETE"| REV["Revoked, for good"]
  OFF -->|"DELETE"| REV
  ACT -->|"POST rotate-secret"| ACT
```

## Journeys

### J1. A configurer sets up the shop's chat

**Where they are.** The helpdesk's settings, the Widgets tab, acting in their organisation.

1. They open the list → `GET /admin/helpdesk/widgets` → `{ widgets, total, page, pageSize }`, newest
   first, revoked ones kept as history; `state=active|inactive|revoked` narrows it.
2. They create one → `POST /admin/helpdesk/widgets` with `name`, and optionally `allowedOrigins`,
   `departmentIds`, `config`, `identityMode`, `offlineMode`, `isActive` → 201 `{ widget }` with its
   public `key`, which the site's snippet names.
3. They open it again → `GET /admin/helpdesk/widgets/{id}` → `{ widget }`.

**Result.** A widget whose `key` the site embeds. It answers pages from its `allowedOrigins` only;
with none, from no page yet.

**If, and else.**

| What is different                                              | Answer                                                         | What the person sees | Next                   |
| -------------------------------------------------------------- | -------------------------------------------------------------- | -------------------- | ---------------------- |
| A site is `http:`, a wildcard, has a path, a user or a port 0  | 422 `helpdesk.widget_config_invalid`, `allowedOrigins.<i>`     | That entry marked    | Write the exact origin |
| A team of another organisation, an inactive or a missing one   | 422 `helpdesk.widget_config_invalid`, `departmentIds.<i>`      | That team marked     | Pick an active team    |
| Two pre-chat fields share a key; a select has no choices       | 422 `helpdesk.widget_config_invalid`, `config.preChat.fields…` | The field marked     | Fix the form           |
| A config key the schema does not know, a colour that is no hex | 400 `REQUEST_VALIDATION`                                       | A client bug         | —                      |
| The widget is another organisation's                           | 404 `helpdesk.widget_not_found`                                | Not found            | —                      |
| No `helpdesk:configure`                                        | 403                                                            | No Widgets tab       | Ask for it             |

**What else changes.** `helpdesk.widget.created` in the audit log, with the name, the identity mode
and the sites.

**Order and time.** The sites are stored as a browser sends them (`https://shop.example`, lower
case, no default port, duplicates merged), so a page's `Origin` is matched by equality alone.

**Can it be taken back.** Changed or revoked; never deleted.

### J2. The configurer changes it, switches it off, or revokes it

1. They change it → `PATCH /admin/helpdesk/widgets/{id}` with any of the create's fields → 200
   `{ widget }`. `config` and `allowedOrigins` are replaced whole.
2. They switch it off → the same with `isActive: false`: a page naming its key is answered as for an
   unknown widget, and its visitors' connections end at the next recheck. `true` switches it back.
3. They revoke it → `DELETE /admin/helpdesk/widgets/{id}` → 200 `{ widget }` with `state: revoked`.

**If, and else.**

| What is different             | Answer                          | What the person sees    | Next           |
| ----------------------------- | ------------------------------- | ----------------------- | -------------- |
| The widget is revoked (PATCH) | 409 `helpdesk.widget_revoked`   | Read-only               | Create another |
| Revoked again (DELETE)        | 200, as it stands; audited once | The same revoked widget | —              |
| The same values written again | 200; not audited                | No change               | —              |

**What else changes.** `helpdesk.widget.updated` with each changed field before and after (the
config only as `configChanged`), `helpdesk.widget.revoked` with the key.

**Can it be taken back.** Switching off, yes. Revoking, no: the key is never issued again, and the
row stays with its visitors and their conversations.

### J3. The configurer makes the signing secret for a host application

**Where they are.** A widget whose `identityMode` is `jwt`, or about to be.

1. They step up (`POST /me/security/step-up`).
2. They make the secret → `POST /admin/helpdesk/widgets/{id}/rotate-secret` → 200 `{ widget, secret }`,
   `Cache-Control: no-store`.

**Result.** The host application signs its users' tokens with `secret` (HS256, the string's bytes as
the key, `aud` the widget's `key`, `exp` at most ten minutes ahead; what the widget then does is
[helpdesk-widget-chat.md](helpdesk-widget-chat.md) J5, and `docs/helpdesk/widget-example/` shows
both sides). The answer is the only place it ever appears: it is sealed by the secret box, and
`hasJwtSecret` says one exists.

**If, and else.**

| What is different     | Answer                        | What the person sees | Next    |
| --------------------- | ----------------------------- | -------------------- | ------- |
| No fresh step-up      | 403 `STEP_UP_REQUIRED`        | The step-up prompt   | Step up |
| The widget is revoked | 409 `helpdesk.widget_revoked` | Read-only            | —       |

**What else changes.** `helpdesk.widget.secret_rotated`, with whether there was one before; never
the secret.

**Order and time.** The previous secret stops verifying at once: there is no overlap, and a token
signed with it is refused from the next call (#183 D9).

**Can it be taken back.** No: a lost secret is replaced by another one.

## Seen as a product

1. **The visitor token** (what D3's widget routes stand on, `visitor-identity.service.ts`): 256
   random bits minted when a browser first opens the chat, answered once and kept only as its
   SHA-256, sent as the `X-Helpdesk-Visitor` header (censored in the request log) and never in a URL.
   It opens one widget of one organisation; anywhere else, missing, malformed, unknown or revoked, it
   is one 401 `helpdesk.visitor_token_invalid`. It has no expiry: it lives as long as its visitor,
   until an erasure revokes it, or retention takes a visitor no conversation has named for 30 days.
   A ban does not revoke it: it refuses it, with the same 401, while the ban stands
   ([helpdesk-bans.md](helpdesk-bans.md)). At most 10 new visitors a minute from one IPv4 address,
   or from one IPv6 /64, which one person holds whole, and 600 a minute for one widget from every
   address together (429 `helpdesk.visitor_start_limited`); each visitor keeps the keyed digests of
   the address it last came from and of that address's /64, for a ban.
2. **A page's origin** must be one of the widget's sites exactly (403 `helpdesk.origin_not_allowed`);
   `https://shop.example.evil.test` is not `https://shop.example`. A request with no `Origin` comes
   from no browser's page and is not held to it.
3. **Linking on sign-in.** On an `instance_session` widget, a person signed in on this instance who
   presents their visitor token has the visitor linked to their account, and its conversations that
   name nobody stamped with them in the same transaction, with what the visitor wrote there: their
   copy, their erasure and a merge of their account then reach them. A visitor linked to another
   account is 409 `helpdesk.visitor_linked_elsewhere`. An erased visitor's token opens nothing again.
   Audited as `helpdesk.visitor.linked`.
4. **The realtime principal `helpdesk.visitor`**: a visitor connects as itself, never as a user, three
   connections at most, and only while it, its widget and its organisation stand.
5. No `http://localhost` for a developer's machine, and no `*.shop.example`: one exact origin per
   site, as the design names no exception.
6. The signing secret has no grace window, so a host application that rotates must switch at once.
   A site user of a `jwt` widget is one visitor per widget (#183 D9): two `jwt` widgets of one
   organisation, each with its own secret, never share a user, even with the same id.
7. The widget's avatar and launcher image are not in its config yet: both name a stored file, which
   needs the asset's organisation checked and an "in use" refusal first.

## Operations told here

| Operation                                         | Journey | Scenario document                                                                                    |
| ------------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------- |
| `GET /admin/helpdesk/widgets`                     | J1      | [scenario](../../endpoints/scenarios/admin-helpdesk/GET_admin_helpdesk_widgets.md)                   |
| `POST /admin/helpdesk/widgets`                    | J1      | [scenario](../../endpoints/scenarios/admin-helpdesk/POST_admin_helpdesk_widgets.md)                  |
| `GET /admin/helpdesk/widgets/{id}`                | J1      | [scenario](../../endpoints/scenarios/admin-helpdesk/GET_admin_helpdesk_widgets_id.md)                |
| `PATCH /admin/helpdesk/widgets/{id}`              | J2      | [scenario](../../endpoints/scenarios/admin-helpdesk/PATCH_admin_helpdesk_widgets_id.md)              |
| `DELETE /admin/helpdesk/widgets/{id}`             | J2      | [scenario](../../endpoints/scenarios/admin-helpdesk/DELETE_admin_helpdesk_widgets_id.md)             |
| `POST /admin/helpdesk/widgets/{id}/rotate-secret` | J3      | [scenario](../../endpoints/scenarios/admin-helpdesk/POST_admin_helpdesk_widgets_id_rotate-secret.md) |
