# Ticketing and live chat: how mature products model them (research digest)

Gathered 2026-12-22 from web searches. Official docs and developer references were used where they turned up. Third-party sources (blogs, community threads, handbooks) are marked **[3p]**. Anything I could not confirm is marked **UNCONFIRMED**. Products change often: check exact limits and defaults against current docs before quoting them in a contract.

---

## 1. Ticket statuses and lifecycle

**Zendesk.** Six statuses: New, Open, Pending, On-hold, Solved, Closed.

- Once a ticket leaves New it cannot go back to New.
- Pending means waiting on the requester. A requester comment moves it back to Open automatically.
- On-hold means waiting on a third party. It is optional, an admin turns it on, and the requester sees it as Open.
- A requester reply reopens a Solved ticket.
- Only the system can set Closed. Agents cannot close by hand, and a reply to a Closed ticket creates a new follow-up ticket linked to the old one.
- Solved→Closed is a configurable automation. [3p] sources quote 4 and 7 days.
- Custom statuses each belong to a fixed category. None can be added to the New or Closed categories.

Sources: https://support.zendesk.com/hc/en-us/articles/8263915942938-About-the-ticket-lifecycle-and-ticket-statuses ; https://developer.zendesk.com/api-reference/ticketing/tickets/custom_ticket_statuses ; https://support.zendesk.com/hc/en-us/articles/4412575861018-Creating-custom-ticket-statuses ; [3p] https://handbook.gitlab.com/handbook/support/readiness/operations/docs/zendesk/tickets

**Freshdesk.** Default statuses are Open, Pending, Resolved and Closed, and they cannot be deleted. Pending pauses the SLA clock. Custom statuses (Blossom plan and up) each carry a "SLA timer on/off" flag. A ticket in a status with the timer off is shown as "On Hold". Auto-closing unanswered tickets after 48–72 h through the Supervisor automation is presented as a recommended practice, not a built-in default. A customer reply reopens a closed ticket. Source: https://support.freshdesk.com/support/solutions/articles/196642-what-do-ticket-statuses-mean-in-freshdesk- ; https://support.freshdesk.com/support/solutions/articles/37600

**Zammad.** States are typed: new, open, pending reminder, pending action (default example: "pending close"), closed, merged.

- "Pending close" needs a date and time, then closes the ticket by itself.
- "Pending reminder" needs a date and time, then notifies the agent.
- Admins can add or rename states under System → Objects → Ticket.
- Pending states do not accumulate SLA time.

Sources: https://admin-docs.zammad.org/en/latest/system/objects.html ; https://user-docs.zammad.org/en/latest/basics/ticket-basics.html ; https://zammad-user-documentation.readthedocs.io/en/latest/zammad-ticket-states.html

**Help Scout.** active / pending / closed / spam. A customer reply to a Pending or Closed conversation makes it Active again. Source: https://developer.helpscout.com/mailbox-api/endpoints/conversations/list ; https://docs.helpscout.com/article/11-understand-conversation-icons-and-colors

**Intercom.** These are two separate models.

- Conversation `state`: open / closed / snoozed (snoozed until a timestamp). Source: https://developers.intercom.com/docs/references/rest-api/api.intercom.io/conversations/manageconversation
- Ticket states come in four fixed categories (submitted, in_progress, waiting_on_customer, resolved). Each state has a separate **internal label and external (customer-facing) label**.
- A customer reply in waiting_on_customer moves the ticket back to in_progress.
- A reply to a resolved ticket does **not** reopen it unless a workflow does so.

Sources: https://developers.intercom.com/docs/references/rest-api/api.intercom.io/tickets/ticket_state ; https://intercom.com/help/en/articles/9730130-how-ticket-states-work

**Chatwoot.** open / resolved / pending / snoozed (`snoozed_until`). Auto-resolve is set per account in days and applies only to open conversations with no recent activity. Source: https://developers.chatwoot.com/api-reference/conversations/toggle-status.md ; [code] https://www.github.com/chatwoot/chatwoot/blob/24b20c10cebd25e61de8d4266c63fde94772e889/app/models/conversation.rb

**Variations.** Products differ on three things:

- whether "waiting on third party" is its own status (Zendesk On-hold) or a custom status with the timer off (Freshdesk)
- whether "closed" is terminal (Zendesk: a reply creates a follow-up ticket) or can be reopened (Freshdesk)
- whether statuses carry separate internal and external labels (Intercom).

**Boring standard:** fixed _categories_ `new → open ⇄ pending (waiting on customer) / on_hold (waiting on third party) → solved → closed`. Admins may add custom statuses inside a category, with an internal and an external label. A requester reply reopens a solved ticket. A job closes solved tickets after N days (default around 4–7). Closed is terminal, and a reply to a closed ticket creates a linked follow-up ticket.

---

## 2. Priorities, types, categories, tags, custom fields

- **Zendesk.** Priority is fixed at Low / Normal / High / Urgent and cannot be renamed. An admin can limit it to Normal and High. Type is Question / Incident / Problem / Task. Task has a due date. Incidents can be linked to a Problem, and solving the Problem solves the incidents. Deactivating Type defaults every ticket to Incident. Sources: https://support.zendesk.com/hc/en-us/articles/4408886739098-About-ticket-fields ; [3p] https://docs.workato.com/connectors/zendesk/ticket-fields
- **Freshdesk.** Priorities: Low / Medium / High / Urgent. The numeric codes are per [3p] https://www.eesel.ai/blog/en/freshdesk-ticket-status-codes.md (Open=2, Pending=3, Resolved=4, Closed=5).
- **Jira Service Management.** Request types plus queues. SLA goals are chosen by JQL (e.g. by priority). See §5.
- **UVdesk.** "Ticket types" under Productivity: https://uvdesk.github.io/uvdemo/productivity/ticket-type.html
- **osTicket.** "Help Topics" act as categories and route to departments: https://docs.osticket.com/en/latest/Features/Visibility%20Permissions.html

**Boring standard:** a fixed 4-level priority (low/normal/high/urgent). An admin-editable `type`/category list, which also drives routing (osTicket help topic). Free-form tags. Typed custom fields per organisation (text/number/select/date/checkbox), with "visible to requester / editable by requester / required on solve" flags.

---

## 3. Groups, departments, teams

| Product     | Concept                                                                                                     | Relation to permissions                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Zendesk     | **Groups** (agents only, every agent belongs to ≥1). **Organizations** (end users and agents) are separate. | The role's ticket-access setting can restrict an agent to _tickets in their groups_ (plus public groups and unassigned), to _their organization_, to _assigned only_, or to _all_. Assigning to another group needs all-tickets access. Custom roles are Enterprise only. https://support.zendesk.com/hc/en-us/articles/4408883763866-Understanding-Zendesk-Support-user-roles ; https://support.zendesk.com/hc/en-us/articles/203662026 |
| Zammad      | **Groups**, with **per-group access levels** per agent: read, create, change, overview, full                | Only "full" makes an agent assignable as owner and sends them notifications. Group permissions apply only on top of the `ticket.agent` role permission. **Roles and groups are orthogonal**: the role gives _capabilities_, the group gives _scope_. https://admin-docs.zammad.org/en/latest/manage/groups/group-permissions.html ; https://admin-docs.zammad.org/en/latest/manage/roles/permissions.html                                |
| osTicket    | **Departments** (own help topics, SLA, email). **Teams** (cross-department agent sets)                      | Each agent has a primary department plus "extended access" to other departments, with a role per department. Team membership grants access to tickets assigned to the team in any department ([3p] forum). https://docs.osticket.com/en/latest/Features/Visibility%20Permissions.html ; https://www.github.com/osTicket/osTicket/wiki/Access-Control                                                                                     |
| Freshdesk   | **Groups** (routing unit: assignment method, capacity)                                                      | Roles can restrict an agent to "group tickets". A restricted agent who is @mentioned still cannot see the ticket. https://support.freshdesk.com/support/solutions/articles/196581-understanding-automatic-ticket-assignment ; https://support.freshdesk.com/support/solutions/articles/231527                                                                                                                                            |
| Chatwoot    | **Inboxes** (a channel; agents are inbox members) plus **Teams** (an assignment target)                     | Built-in roles Administrator and Agent. An agent sees conversations of inboxes they belong to. Custom roles exist (a set of permissions). https://www.chatwoot.com/hc/user-guide/articles/1741923706-manage-team-access-control-with-flexible-role_based-permissions ; https://developers.chatwoot.com/api-reference/introduction                                                                                                        |
| LiveChat    | **Groups** (routing unit; each group chooses automatic or manual assignment)                                | https://www.livechat.com/help/chat-assignment/                                                                                                                                                                                                                                                                                                                                                                                           |
| Rocket.Chat | **Departments** (routing, offline email, transfer target)                                                   | Agents are department members. Transfer needs the "Transfer Livechat Guests" permission. https://docs.rocket.chat/departments ; https://docs.rocket.chat/docs/omnichannel-conversations                                                                                                                                                                                                                                                  |
| UVdesk      | **Groups** containing **Teams** (subgroups)                                                                 | https://uvdesk.github.io/uvdemo/users/groups.html ; https://uvdesk.github.io/uvdemo/users/teams.html                                                                                                                                                                                                                                                                                                                                     |
| FreeScout   | **Mailboxes** (per-user mailbox access) plus a Teams module                                                 | Team members do not get mailbox access automatically. https://www.freescout.net/?p=51933                                                                                                                                                                                                                                                                                                                                                 |

**Answer to "are departments roles?"** In every mature product: **no**. A department, group or team is a _routing and visibility scope_. A role is a _capability set_. They combine as "role R, applied within groups G1, G2", most explicitly in Zammad (per-group access levels) and osTicket (a role per department).

**Boring standard:** `Department` (per organisation) = routing target + visibility scope + its own business hours, SLA and offline behaviour. Agent membership in a department carries an access level (at least: `view`, `reply`, `full`/assignable). The role-level "ticket scope" is one of `assigned_only | my_departments | all`.

---

## 4. Assignment and routing

- **Rocket.Chat** routing algorithms ("queue types"):
  - _Auto selection_: the agent with the lowest chat count; ties go by order.
  - _Manual selection_: a shared "Queued Chats" list where the first agent to take a chat removes it for everyone.
  - _Load balancing_: by number of ongoing chats, also weighing online status and time engaged.
  - _Load rotation_: a mix of the two above.
  - _External service_: Rocket.Chat GETs your URL with an `X-RocketChat-Secret-Token` header.

  Source: https://docs.rocket.chat/use-rocket.chat/omnichannel/omnichannel-admins-guide/queue-types-routing-algorithm

- **Chatwoot**: round-robin or "balanced" assignment over available inbox members. **Agent Capacity Policies** cap open conversations per agent per inbox, with exclusions by label or age. An agent at the cap is skipped. If nobody is under the cap, the conversation stays unassigned in the queue. Caps affect only new auto-assignments. An agent can be on one policy at a time. https://www.chatwoot.com/hc/user-guide/articles/1741998212-agent-capacity
- **Freshdesk Omniroute**: round-robin (the agent whose last assignment is oldest; agents at capacity are skipped), load-based, and skill-based routing. Only tickets with an active SLA timer count toward load, and statuses can be excluded from the count. https://support.freshdesk.com/support/solutions/articles/238979 ; https://support.freshdesk.com/support/solutions/articles/221904-configure-round-robin-ticket-routing
- **LiveChat**: a per-agent concurrent chat limit. When every accepting agent is at the limit, new visitors queue. A group can use automatic assignment or manual pickup from the queue. https://www.livechat.com/help/queue-configuration/ ; https://www.livechat.com/help/chat-assignment/
- **Intercom**: balanced assignment and round robin skip teammates whose status is Away. https://www.intercom.com/help/en/articles/6522874-manage-teammate-status

**Boring standard:** a per-department `assignment_mode ∈ {manual, round_robin, least_loaded}`. A per-agent `max_concurrent` limit (chat), plus an optional ticket capacity. Only agents who are online and accepting work count. Anything not assigned goes to a visible queue, and agents can claim from it. Skills-based and external routing come later through a hook.

---

## 5. SLA policies and business hours

- **Zendesk.** SLA policies are ordered and matched by conditions such as priority. Metrics are first reply time, next reply time, periodic update, requester wait time, agent work time and total resolution time.
  - Requester wait time pauses in Pending. Agent work time pauses in Pending and On-hold.
  - First and next reply time do **not** pause on Pending or On-hold.
  - An agent-created ticket with a public comment satisfies first reply time immediately.
  - Each metric has a `business_hours` flag.

  Sources: https://support.zendesk.com/hc/en-us/articles/5600997516058-About-SLA-policies-and-how-they-work ; https://developer.zendesk.com/api-reference/ticketing/business-rules/sla_policies/ ; https://support.zendesk.com/hc/en-us/articles/4408825745690-Can-I-pause-the-SLA-timer-or-reset-it-under-certain-conditions

- **Zendesk schedules.** A time zone plus weekly hours plus holidays (exceptions). Enterprise accounts can have several schedules, and a ticket uses the schedule applied to it. Deleting every schedule falls back to calendar hours. https://support.zendesk.com/hc/en-us/articles/4408842938522-Setting-your-schedule-with-business-hours-and-holidays ; API: https://developer.zendesk.com/api-reference/ticketing/ticket-management/schedules/
- **Zammad.** SLAs tie to a calendar (business hours and holidays).
  - Metrics are first response, update time and solution time.
  - First response and solution time apply once per ticket, and moving the ticket to another group does not reset them.
  - Agents are warned about 15 minutes before escalation.

  https://admin-docs.zammad.org/en/latest/manage/slas.html

- **Jira Service Management.** Each SLA is a stopwatch with **start / pause / stop conditions**, e.g. pause on "Waiting for Customer". Goals are matched by JQL, first match wins, and the docs advise matching on priority rather than status. A calendar exists per project. Completed cycles are never recalculated when the configuration changes. https://confluence.atlassian.com/servicemanagementserver/setting-up-slas-939926373.html
- **Freshdesk.** A per-status "SLA timer on/off" setting (see §1).

**Boring standard:** `BusinessCalendar` (time zone, weekly intervals, holiday dates) per organisation, optionally per department. An `SlaPolicy` is an ordered list matched by conditions (priority, department, type), with targets for `first_response`, `next_response` and `resolution`, in business or calendar time. Timers pause on statuses flagged "waiting". Breach and warning events go through a scheduled worker. Store the computed `due_at` per target on the ticket, and recompute it on a status change.

---

## 6. Agent productivity: macros, notes, mentions, collision, merge/split, CSAT

- **Macros / canned responses.** Zendesk macros bundle actions: a public reply _or_ internal note, field changes, tags, assignee, subject, followers, attachments, and starting a side conversation. Macros are shared (by an admin, to all agents or to groups) or personal; the shared limit is 5,000. https://support.zendesk.com/hc/en-us/articles/4408844187034-Creating-macros-for-tickets ; https://support.zendesk.com/hc/en-us/articles/4408829558938-Using-macros-to-start-side-conversations . Freshdesk canned responses are global or personal and support placeholders such as requester name or ticket URL. https://support.freshdesk.com/support/solutions/articles/231527 . Intercom does not allow one macro to both reply and add a note. https://www.intercom.com/help/en/articles/6433193-creating-and-managing-macros
- **Internal notes and @mentions.** Freshdesk sends a mentioned agent a notification, but a restricted agent who is mentioned still cannot see the ticket: visibility is not widened by a mention. https://support.freshdesk.com/support/solutions/articles/231527
- **Collision detection.** Zendesk shows an eye icon in views when another agent is viewing a ticket. Inside the ticket it separates "viewing" from "editing". https://support.zendesk.com/hc/en-us/articles/9186264597146-Avoiding-agent-collision
- **Merge.** In Freshdesk a merge is irreversible. The primary ticket gets a private note containing the secondary tickets' conversations. Secondary tickets get a private note by default so the requester is not emailed. Custom roles need the merge/split permission. A reply can be **split** into a new ticket. https://support.freshdesk.com/support/solutions/articles/231527 ; https://support.freshdesk.com/support/solutions/articles/225145
- **CSAT.** In Zendesk, a system automation emails a Good/Bad survey **24 h after Solved**. Messaging channels show the survey immediately on solve. Newer CSAT supports 1–5 scales. [3p] tip: guard against surveys on bot-solved tickets. https://support.zendesk.com/hc/en-us/articles/4408822875034-Enabling-legacy-CSAT-customer-satisfaction-ratings ; https://support.zendesk.com/hc/en-us/articles/7689997846554-Sending-a-CSAT-survey-to-your-customers

**Boring standard:**

- canned responses (org-wide, per-department or personal) with `{{placeholders}}`
- message `visibility ∈ {public, internal}`; @mention notifies but never grants access
- a presence-based "viewing / typing" indicator per ticket over WebSocket
- irreversible merge that leaves an internal note on both tickets; split a message into a new ticket
- a CSAT survey (1–5 or good/bad plus a comment) sent N hours after solve, once per solve.

---

## 7. Email-to-ticket and reply-by-email

- **Zendesk** threads an incoming email by:
  - (a) `In-Reply-To` / `References` matched against stored Message-IDs
  - (b) an encoded ID in the body, e.g. `[1G7EOR-0Q2J]`
  - (c) an encoded ID in the receiving address, e.g. `support+id1G7EOR-0Q2J@…`

  It warns that a static Message-ID makes unrelated emails thread together. Sources: https://support.zendesk.com/hc/en-us/articles/8396827889946-How-are-incoming-emails-threaded-to-tickets ; https://support.zendesk.com/hc/en-us/articles/4408821051034-Why-do-emails-thread-to-the-wrong-ticket

- **Zammad**: a ticket number in the subject (e.g. `[Ticket#…]`) plus optional extra follow-up detection on `References` or the body. The body search can produce false matches, and changing the ticket number format breaks follow-ups. [3p/community] https://community.zammad.org/t/advanced-reference-detection-by-references-header/14519 ; https://github.com/zammad/zammad-admin-documentation/blob/6.2/settings/ticket.rst
- **Chatwoot**: a per-conversation reply address `reply+<id>@<MAILER_INBOUND_EMAIL_DOMAIN>`, which needs an inbound provider (SES, SendGrid, Mailgun) forwarding to its ingress. https://developers.chatwoot.com/self-hosted/configuration/features/email-channel/conversation-continuity ; reply format per [3p] https://forum.cloudron.io/topic/9124/live-chat-issue-with-email-replies/18
- **Intercom**: In-Reply-To and References matching. Every outgoing email needs a unique Message-ID. Google Groups / DMARC header rewriting breaks threading. https://www.intercom.com/help/en/articles/7996715-email-threading
- **Help Scout**: I could not confirm the official threading rules (**UNCONFIRMED**). A [3p] doc says the conversation ID is embedded in the reply-to address. https://integrationkings-client-support.helpscoutdocs.com/article/445-include-conversation-number-for-customer
- **Loop prevention (RFC 3834).** Do not auto-respond to a message that carries `Auto-Submitted` with any value other than `no`. Mark your own automatic replies `Auto-Submitted: auto-replied` and other automatic mail `auto-generated`. https://www.rfc-editor.org/rfc/rfc3834 ; keyword registry https://www.iana.org/assignments/auto-submitted-keywords/auto-submitted-keywords.xhtml . FreeScout accepts mail from auto-responders but sends no auto-reply to them. https://github.com/freescout-helpdesk/freescout

**Boring standard:**

- Each outgoing email gets a unique `Message-ID` and is stored against its message.
- Reply-To is a tokenised address `support+<opaque-token>@inbound-domain`.
- On inbound mail, match in this order: reply token → In-Reply-To/References → `[#ticket-ref]` in the subject → otherwise create a new ticket.
- Never auto-reply to `Auto-Submitted≠no`, `Precedence: bulk/list`, or our own address. Rate-limit auto-replies per sender.

---

## 8. Guest vs signed-in requesters, identity verification, continuity

- **Intercom**: legacy `user_hash = HMAC-SHA256(secret, user_id or email)`. The newer recommendation is a **JWT (HS256)** with `exp` passed as `intercom_user_jwt`, which can expire and be revoked by rotating the key. Once enforced, unsigned requests are rejected. https://developers.intercom.com/installing-intercom/web/identity-verification ; https://www.intercom.com/help/en/articles/10807823-migrating-from-identity-verification-to-messenger-security-with-jwts
- **Chatwoot**: `identifier_hash = HMAC-SHA256(inbox_hmac_token, identifier)` passed in `setUser`. `$chatwoot.reset()` on logout. Contacts get a per-session `pubsub_token`. Known gap: no timestamp, so no replay protection (GitHub #5479). https://www.chatwoot.com/docs/website-sdk/identity-validation ; https://github.com/chatwoot/chatwoot/issues/5479
- **Crisp**: `$crisp.push(["set","user:email",[email, signature]])`, where the signature is an HMAC-SHA256 of the email. https://docs.crisp.chat/guides/chatbox-sdks/web-sdk/identity-verification/
- **tawk.to Secure Mode**: `hash = HMAC-SHA256(email, site API key)` on `Tawk_API.visitor` / `setAttributes`. The docs also describe a userId-based hash for the login API, and the two are **inconsistent**. https://developer.tawk.to/jsapi/
- **Zendesk messaging**: a JWT signed with an admin-issued key ID and secret carrying `external_id` (stable, unique, at most 255 characters). The visitor is recognised as the same person across devices and browsers. Email resolves identity only when no external_id match exists. The JWT endpoint returns 401/403 so the widget falls back to anonymous. https://developer.zendesk.com/documentation/zendesk-web-widget-sdks/sdks/web/enabling_auth_visitors/ ; https://support.zendesk.com/hc/en-us/articles/4411666638746-Setting-up-user-authentication-for-messaging
- **Shopify Inbox**: customers with new accounts must sign in. Customers with legacy accounts give a name and email before messaging. https://help.shopify.com/en/manual/inbox/conversations

**Boring standard:** anonymous visitors get a server-issued opaque visitor token, stored in localStorage. That gives continuity across pages on the same device. Signed-in users are identified by the host app's own session, or by a short-lived signed JWT for third-party embeds; never by a bare HMAC that does not expire. That gives continuity across devices. On login, merge the visitor's conversations into the user if the instance allows it. On logout, reset.

---

## 9. Live chat specifics

- **Presence.** Intercom shows teammates as Active or Away. A teammate with no Intercom tab open for more than 5 minutes appears Away to customers, though their real status and assignments are unchanged. Away teammates are skipped by assignment. https://www.intercom.com/help/en/articles/6522874-manage-teammate-status . LiveChat has "accepting chats" (queue docs). The auto-away details are **UNCONFIRMED**.
- **Typing.** LiveChat "sneak peek" shows agents the visitor's text before it is sent. https://www.livechat.com/help/how-to-chat-window/ . Chatwoot has `conversation_typing_on/off` events (see §10).
- **Read receipts.** Intercom Messenger shows "Seen" and it cannot be turned off. The first customer message is marked Seen only when a teammate starts drafting a reply. https://www.intercom.com/help/en/articles/258-real-time-messaging-explained . LiveChat has `events_seen_up_to` per customer (see §10).
- **Queue position.** Rocket.Chat has a setting that calculates and dispatches waiting-queue statistics (position and estimated wait), and a Maximum Queue Wait Time. https://docs.rocket.chat/omnichannel-admins-guide
- **Transfer.** Rocket.Chat forwards to an agent or a department. Transfers to offline agents or disabled departments are not allowed. https://docs.rocket.chat/docs/omnichannel-conversations
- **Offline.** Rocket.Chat shows an offline form when no agent is available, with an optional email address per department. https://docs.rocket.chat/omnichannel-admins-guide . Chatwoot has per-inbox business hours with an off-hours message. Business hours do not block incoming messages. https://www.chatwoot.com/hc/user-guide/articles/1677580558-website-live-chat-settings-explained
- **Pre-chat form.** In Chatwoot the standard fields are name, email and phone, plus custom attributes. A form submission creates a contact. https://www.chatwoot.com/hc/user-guide/articles/1677580558-website-live-chat-settings-explained
- **Inactivity.** LiveChat has three timeouts, set in minutes: transfer to another agent, mark inactive, and close. https://www.livechat.com/help/inactivity-how-it-works/
- **Proactive messages.** LiveChat targeted messages can target by URL, time on page, pages viewed, referrer and location. https://www.livechat.com/help/targeted-messages
- **Widget configuration.** Colour, greeting, position and language are standard in every product. The Crisp widget language can follow the site language. https://help.crisp.chat/en/article/how-can-i-change-the-chatbox-language-1snv3e4
- **Chat-to-ticket conversion.** Not researched in depth (**UNCONFIRMED** per product). Zendesk, Chatwoot and Intercom treat chat and email as one conversation or ticket object rather than converting between them.
- **Spam and ban.** Crisp "Triage" can block incoming messages. https://crisp.chat/en/blog/april-2025-product-update/ . Zoho SalesIQ bans by IP and warns that a shared IP blocks several users. https://help.zoho.com/portal/en/community/topic/wfh-tip-9-keep-your-spammers-and-harassers-away-from-accessing-your-chat-window-with-block-ips . The tawk.to ban feature is **UNCONFIRMED**.

**Boring standard:**

- agent presence `online | away | offline` from heartbeats, with auto-away after N minutes without a connection
- typing events that are never stored
- per-participant `last_read_message_id` for read state
- queue position computed on the server
- transfer to an agent or department, with a system message
- an offline form that becomes a ticket
- pre-chat form fields configured per widget
- inactivity auto-close (e.g. 30 min) by a worker
- a ban by visitor token, user, or IP/CIDR, plus a per-token and per-IP message rate limit.

---

## 10. Real-time APIs, reconnection, ordering

- **LiveChat / Text RTM** (agent and customer). A WebSocket. Login must happen within 30 s of connecting. A ping keeps the connection alive. Server **pushes** have **no retries**. Webhooks mirror pushes, except the typing indicator, which has no webhook. Customers subscribe to pushes at login. Seen state is `events_seen_up_to`. Disconnect reasons (`connection_evicted`, `connection_timeout`, token expired) say whether to reconnect. No replay was found: catch-up is by calling `list_threads` / `get_chat` (my inference; **UNCONFIRMED**). https://platform.text.com/docs/customer-chat-api/rtm-reference/ ; https://developers.livechat.com/docs/messaging/customer-chat-api/rtm-pushes
- **Chatwoot**: an ActionCable WebSocket `wss://host/cable`, subscribing to `RoomChannel` with a `pubsub_token`. The user token receives all account events. The contact token is scoped to its session. Events include `conversation.created`, `conversation.status_changed`, `message.created`, `message.updated`, `conversation_typing_on/off` and `presence.update`. Webhooks are a separate system (`message_created`, …). https://www.chatwoot.com/docs/product/others/websocket-events ; [3p] https://hookdeck.com/webhooks/platforms/guide-to-chatwoot-webhooks-features-and-best-practices
- **Rocket.Chat livechat**: REST endpoints for visitors are authenticated by a **visitor token** chosen by the client (`/api/v1/livechat/visitor`, `/livechat/room?token=`, `/livechat/config`), plus realtime (DDP) subscriptions `stream-room-messages` and `stream-livechat-room`. https://developer.rocket.chat/apidocs/omnichannel-api ; https://developer.rocket.chat/reference/api/realtime-api/livechat-api
- **Intercom**: no public realtime socket. Webhook topics include `conversation.user.created`, `conversation.admin.replied` and `conversation.admin.assigned`; they are versioned. https://developers.intercom.com/docs/references/webhooks/webhook-models
- **Zendesk Sunshine Conversations**: webhooks with `conversation:message` triggers. A **switchboard** decides which integration (bot, agent desk, custom) controls a conversation, through `passControl` and `releaseControl`; `deliverStandbyEvents` decides whether integrations not in control still receive events. https://developer.zendesk.com/documentation/conversations/messaging-platform/programmable-conversations/switchboard/ ; https://developer.zendesk.com/documentation/conversations/messaging-platform/programmable-conversations/receiving-messages/
- **Reference pattern for catch-up (Discord gateway).** The client keeps `session_id` and the last sequence number. It resumes with `seq`, the server replays the missed events in order, and a stale `seq` forces a full re-identify. https://docs.discord.com/developers/events/gateway

**Boring standard:** the socket only delivers events; it is never the source of truth. The database message is written first, and its id is monotonic per conversation. Every event carries `conversationId` and a per-conversation `seq`. On reconnect, the client calls `GET /conversations/:id/messages?after_seq=` (or a sync endpoint with an account-level cursor), and the client discards duplicates by id. Pings and heartbeats keep the connection alive. A client-generated `client_message_id` makes sends idempotent. Webhooks for integrations carry the same payloads, are signed, and are retried.

---

## 11. Live and automatic translation

- **Intercom (AI Inbox Translation, GA October 2025).**
  - Customer messages are shown in each teammate's own "Your language". The translation is generated **on demand** the first time a teammate who reads that language opens the conversation.
  - A per-message toggle switches between original and translation. A per-conversation off switch affects only that teammate's view.
  - Teammates can opt out of translation for languages they speak.
  - The customer's language is detected from their messages. A Language override on the customer takes priority over detection for the Messenger, Fin and Workflows, but not for teammates' manual replies.
  - The teammate's reply is translated **before sending**, and unticking "Translate conversation" shows what the customer actually received.
  - Emoji-only and symbol-only messages are skipped. A glossary is supported.

  Sources: https://www.intercom.com/help/en/articles/16296591-understanding-translation-behavior-in-intercom ; https://www.intercom.com/changes/en/114355-ai-inbox-translations-is-now-generally-available ; https://intercom.com/help/en/articles/10545610-how-to-use-ai-inbox-translations

- **Zendesk.** Agents can "Show original" on customer messages. Agent replies are translated before delivery. In messaging, end users see a "Translated" label with no toggle. Zendesk's own docs contradict each other on whether agents can see the translated version of their own replies. https://support.zendesk.com/hc/en-us/articles/4408832500506-Understanding-conversation-translation ; https://support.zendesk.com/hc/en-us/articles/6327770807450-Translating-conversations-in-tickets
- **Freshchat Live Translate.** Agent replies are auto-translated into the user's language, and "Show Translated" toggles the view. Freddy detects the language and the agent can override it. Older accounts needed their own Google Translate API key. https://crmsupport.freshworks.com/support/solutions/articles/50000004405-translate-replies-in-real-time-with-live-translate
- **Chatwoot.** Manual per-message "Translate" through a Google Translate integration (the customer supplies a service-account key) into the account or agent language. No automatic mode was found. https://www.chatwoot.com/hc/user-guide/articles/1679916448-how-to-translate-your-messages-with-google-translate
- **Crisp.** Marketing pages describe operator live translation per chat and automatic translation while typing. No help-centre spec was found, and **MagicMap/translate details are UNCONFIRMED**. https://crisp.chat/en/livechat/realtime-chat-translation/
- **LiveChat.** No native feature was confirmed; translation comes through marketplace apps such as Lingmo and AI Translator. https://www.livechat.com/marketplace/apps/lingmo-translate-for-livechat/

**Boring standard:**

- Store the **original** text plus `detected_language` on the message, and keep translations in a side table `(message_id, target_lang, text, provider)`, cached and generated on demand.
- Conversation setting: `customer_language` (detected, or overridden by the widget locale).
- Agent setting: `my_language` plus "auto-translate incoming" on/off.
- For outgoing messages, the agent writes in their own language and the system stores both the original and the sent translation, so the customer receives the translation and the agent can see what was sent.
- The provider is metered and multi-provider, with a kill switch.

---

## 12. Reports and metric definitions

- **Zendesk.**
  - First reply time: ticket creation to the first _public_ agent comment, in calendar or business hours.
  - Full resolution time: creation to the _latest_ solve.
  - Requester wait time: time in New, Open or On-hold.
  - Agent wait time: time in Pending ([3p] definition).
  - Waiting times plus solved time do not add up to resolution time once a ticket is reopened.

  https://support.zendesk.com/hc/en-us/articles/4408834848154-About-native-Support-time-duration-metrics ; https://developer.zendesk.com/api-reference/ticketing/tickets/ticket_metrics/

- **LiveChat.**
  - Missed chat: no agent or bot replied; the automatic greeting does not count; a transferred chat is not counted as missed.
  - Queue abandonment: visitors who left the queue before reaching an agent.
  - First response time: the first reply from a human or AI agent.
  - Average response time: the average over all replies.
  - Chat duration.

  https://www.livechat.com/help/missed-chats-report/ ; https://www.livechat.com/help/chat-reports/

- **Shopify Inbox.** Conversation volume, response time, and chats that led to sales. https://help.shopify.com/en/manual/inbox

**Boring standard:** store raw timestamps per ticket or conversation and derive the metrics from them: `first_response_at`, `solved_at` (latest), `reopen_count`, per-status durations (calendar and business), `queued_at`/`assigned_at`/`accepted_at` for chat wait time, `missed` (no human reply before close), and CSAT score. Report backlog = open + new count at time T. Agent performance = replies, solved count, average first response time, average handle time and CSAT, grouped by agent, department and channel.

---

## 13. Data protection

- **Zendesk.**
  - Deleting a user is a **soft delete** for 30 days, then permanent.
  - A permanently deleted user is replaced by "Permanently Deleted User" in fields and conversation data.
  - A user who is the requester on an unclosed ticket cannot be deleted.
  - **Deletion schedules** automatically delete tickets closed for more than 120 days that are older than N; they are inactive when created.
  - Manually deleted tickets are soft-deleted for 30 days and removed after 90 days.

  https://support.zendesk.com/hc/en-us/articles/4408821737498-Deleting-end-users ; https://support.zendesk.com/hc/en-us/articles/4408845703194-Forgetting-a-user-in-Zendesk ; https://support.zendesk.com/hc/en-us/articles/6388012977306-Creating-ticket-deletion-schedules ; https://developer.zendesk.com/api-reference/ticketing/business-rules/deletion_schedules/

- **Intercom.**
  - Permanent user deletion: newer docs give a 7-day recovery window, with processing completed within 90 days.
  - Conversation delete: retained 7 days by default (`retain_metrics`), or immediate and irreversible with `retain_metrics=false`.
  - Inactive visitors are removed after 9 months.

  https://developers.intercom.com/docs/references/rest-api/api.intercom.io/conversations/deleteconversation ; https://developers.intercom.com/docs/references/1.3/rest-api/users/delete-users ; https://www.intercom.com/blog/data-privacy-compliance

- **Attachments (Zendesk).**
  - **Malware scanning** after upload: suspected files are hidden from end users, agents cannot open them, and admins can review and restore. Scanning now also covers messaging channels.
  - "Enable secure downloads" requires sign-in to open attachments.
  - "Private end-user attachments" requires sign-in only for files that customers upload.
  - [3p] researchers found public attachment links being abused by default.

  https://support.zendesk.com/hc/en-us/articles/4483794022170-Managing-malicious-attachments ; https://support.zendesk.com/hc/en-us/articles/10223024943770-Announcing-end-user-private-attachments-for-Zendesk-Support ; https://support.zendesk.com/hc/en-us/articles/10561175103514-Announcing-malware-scanning-for-messaging-channels ; https://developer.zendesk.com/documentation/zendesk-web-widget-sdks/messaging_private_attachments/

- **Chatwoot retention / erasure.** Not researched; **UNCONFIRMED**.

**Boring standard:**

- Ticket and chat attachments are **private files**, downloaded through short-lived signed URLs after an authorisation check, and malware-scanned before they are delivered.
- Retention policy per organisation: delete or anonymise closed tickets and chats older than N days, using a worker and an audit entry.
- Erasure anonymises the requester (placeholder name, scrubbed message bodies, deleted attachments) and keeps metric rows.
- Export (DSAR) includes the requester's tickets, messages and attachments.

---

## 14. Mobile operator apps and push

- **Chatwoot.** The mobile app uses the same REST API plus ActionCable as the web app. Push goes through **FCM v1**. A self-hosted instance either relays through Chatwoot's push relay (`ENABLE_PUSH_RELAY_SERVER=true`) to the official app, or uses its own Firebase service account for a white-labelled app. v3.10 changed the FCM API. https://developers.chatwoot.com/self-hosted/custom-mobile-app ; https://www.chatwoot.com/hc/handbook/articles/1687935909-push-notification
- **Shopify Inbox.** Staff reply from desktop or mobile, and both merchants and customers get notifications. https://help.shopify.com/en/manual/inbox
- **LiveChat and Crisp mobile apps.** API contracts not researched (**UNCONFIRMED**). LiveChat's sneak peek exists on Android ([3p] LiveChat updates page).

**Boring standard:** mobile and third-party operator tools use the **same** agent REST and WebSocket API as the admin panel; no private endpoints. Register a device token (`POST /me/devices {platform, token}`) and send push through FCM/APNs from the worker, using the existing multi-provider pattern. Push only when the agent has no active socket, or always for assigned items. Deep links carry the conversation id.

---

## 15. Marketplaces and multi-tenant patterns

- **Amazon Buyer-Seller Messaging.**
  - All buyer communication must go through it, and it is the only approved channel.
  - Proactive messages are allowed only to buyers who contacted the seller or bought from them.
  - Marketing is prohibited, and messages must be necessary for the order or for customer service.
  - Sending channels: templates, apps or the API.
  - The [3p] "reply within 24 h" rule is **UNCONFIRMED** in Amazon's own docs.

  https://sellercentral.amazon.com/help/hub/reference/external/G1701

- **Etsy.** Members message through Etsy's Messages tool. Etsy **scans messages** for spam, scams and attempts to move a transaction off Etsy. Users can report spam and block members. The seller policy requires timely replies. https://help.etsy.com/hc/en-gb/articles/32206141311767-How-and-Why-Etsy-Scans-and-Reviews-Messages ; https://www.etsy.com/legal/sellers/
- **Shopify Inbox.** Chat per store. The merchant sees the shopper's context: products viewed, cart, and past orders. https://help.shopify.com/en/manual/inbox/conversations
- **Chatwoot.** One installation holds many **accounts**, each with its own inboxes, agents and contacts. The Application API is scoped by `/api/v1/accounts/{id}`. A super-admin **Platform API** creates accounts and users, and can only reach objects it created or was granted. https://developers.chatwoot.com/api-reference/introduction ; https://developers.chatwoot.com/contributing-guide/chatwoot-platform-apis.md
- **Crisp.** One workspace (website) holds an inbox with routing rules: ordered, top-down, on segments, custom data, language or location. https://help.crisp.chat/en/article/how-do-routing-assign-work-qjl2d2/

**Boring standard:** a conversation or ticket belongs to an **owning organisation**: the platform itself, or a seller/vendor organisation for marketplace chats. A buyer starts it from a seller context (shop page, product, order), and that sets the owner and optionally links an order or product. The seller's agents see only their organisation's conversations, scoped further by department. Platform staff with an explicit "support oversight" capability can view, moderate, and take over or escalate any conversation, and every view is audited. Messages pass through a moderation hook (spam, off-platform contact) and can be reported by either party.

---

## Standard model summary

| Area            | Boring standard                                                                                                                                                                                                                         |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ticket status   | Categories new/open/pending/on_hold/solved/closed. Custom statuses within a category, with internal and external labels. Reply reopens a solved ticket. Auto-close after N days. A reply to a closed ticket creates a linked follow-up. |
| Classification  | Fixed 4-level priority. Editable type/category list (drives routing). Tags. Typed custom fields per org.                                                                                                                                |
| Departments     | A routing and visibility scope, distinct from roles. Membership has an access level. Role scope is assigned / my departments / all.                                                                                                     |
| Routing         | Per department: manual, round robin or least loaded. Per-agent concurrency limit. Unassigned work waits in a visible queue. Only online agents are eligible.                                                                            |
| SLA             | Calendar (time zone, hours, holidays). Ordered policies by priority, department or type. First response / next response / resolution targets. Pause on "waiting" statuses. Stored `due_at`. Worker emits warning and breach events.     |
| Productivity    | Canned responses with placeholders. Internal notes. @mention (never widens access). Collision presence. Irreversible merge with notes. Split. CSAT N hours after solve.                                                                 |
| Email           | Unique Message-ID per send. Tokenised reply address. Match by token → In-Reply-To/References → subject ref. RFC 3834 loop guard.                                                                                                        |
| Identity        | Opaque visitor token for anonymous visitors. Host session or short-lived signed JWT for known users. Merge conversations on login.                                                                                                      |
| Live chat       | Presence with auto-away. Transient typing events. `last_read` per participant. Queue position. Transfer to agent or department. Offline form becomes a ticket. Pre-chat form. Inactivity close. Ban and rate limit.                     |
| Realtime        | DB-first. Per-conversation `seq`. Socket only delivers. Reconnect then fetch `after_seq`. Idempotent `client_message_id`. Signed, retried webhooks.                                                                                     |
| Translation     | Store the original plus detected language. Translations cached per target language, generated on demand. Agent `my_language`. Outgoing message stores the original and the sent text. Metered multi-provider.                           |
| Metrics         | Raw timestamps → first response time, resolution time, wait time, missed chats, backlog, CSAT, per-agent and per-department reports.                                                                                                    |
| Data protection | Private attachments with signed URLs and malware scan. Per-org retention job. Anonymising erasure. DSAR export.                                                                                                                         |
| Mobile          | Same agent API. Device-token registry. FCM/APNs via the worker.                                                                                                                                                                         |
| Marketplace     | Conversation owned by an organisation (platform or seller). Buyer starts it from a seller context. Seller agents scoped to their org. Audited platform oversight capability. Moderation hook and reporting.                             |
