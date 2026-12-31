# Admin panel: screens, in build order

One block per screen, named by its id in [endpoints.md](endpoints.md), which has its operations.
**Nav** is the item's key in `GET /admin/navigation`; a block without one is reached from the shell
or from another screen. Gaps `D…` are those still open in #20, `B…` those of the production
readiness list, done or in #17; one marked _unverified_
is to be checked before it is believed.

## Phase 1: Access

### `sign-in`

Sign in, the challenge, the second factor, forgotten password. [foundation.md](foundation.md#session)
has the three answers of a sign-in. Read the instance's logo, title and direction from `GET /config/`
first, so that the page is branded before anybody signs in; `logo` and `favicon` are null until an operator
sets them, and the panel shows its own mark. The password-reset request answers the
same for a known and an unknown address: say "if the account exists".

### `my-account`

Profile, password and email (the current password, or step-up for the email), panel language, second
factor and passkeys, recovery codes (shown once), sessions and trusted devices, sign-in history,
notification preferences. Security lives under `/me/security`, not `/admin`. `twoFactor.enabled` is
true for an account whose only second factor is a passkey, and `twoFactor.hasPasskey` says whether one
is enrolled. Such an account steps up with its passkey: `POST /me/security/step-up/options`, then
`POST /me/security/step-up` with `webauthn: { authToken, response }`. The operator's own email changes in
two steps: `PATCH /admin/auth/me` `{ email }` leaves `email` as it was and answers `pendingEmail` and
`pendingEmailExpiresAt` until the link is followed: show the pending address. The link in the email lands
the operator on **this page, `/account?emailStatus=…`** (#214); without a session, sign in first and keep the
query. Show a message from it: `changed` (the new address signs in now), `verified`, `unavailable` (somebody
took the address meanwhile: ask again with another) or `expired` (ask again). Take the address from
`GET /admin/auth/me`, never from the query. A spent or cancelled link lands on the storefront with
`status=invalid`: nothing says whose it was. It needs `ADMIN_APP_URL` set on the instance.

**The operator's own phone** is the account's, `GET /me/profile` (`phone`, `phoneVerified`, `pendingPhone`), and what a test
message by SMS is sent to; it must be verified. A new number is `PATCH /me/profile` `{ phone }` (step-up), a number that is
there and not verified is `POST /me/profile/phone/code` (no step-up; 409 `account.phone_already_verified`), and both end with
`POST /me/profile/phone/confirm` `{ code }`, or `DELETE /me/profile/phone` to give up. Six requests an hour, together. `/me/phones/` is
something else, the contact numbers of an address book: nothing there is ever verified, so do not send an operator to it.
**This browser's push** is `/me/push-devices`: `POST` registers it, `GET` lists them, `DELETE /me/push-devices/{id}` removes one.

## Phase 2: Shell and shared kits

### `shell`

- **Sidebar**: render what `GET /admin/navigation` returns: groups, items, badges, `quickCreate`. Do
  not write a menu by hand. Items carry a panel `path`: **use these as the panel's routes**, since
  search results use the same (`/commerce/orders/{id}`). `PUT /admin/navigation/preferences` pins,
  hides and reorders per operator; `hidden` lists the items the operator hid, to offer them again, and `order` is the order
  they saved, by group. Send only the fields that changed: one left out is kept.
- Each item has `keywords`, for the search box alone: its name in the other languages and what people call it.
- Icons are names, for the panel to map. Labels come in the language of the request (English and
  Persian today). An item the operator can open and not create in has `creatable: false`.
- **`readOnly: true`**: every organisation shares what the screen shows, and the operator acts in one of them. Draw the
  list without its buttons, and say once, above it, that it is changed from the instance's own organisation. False says
  nothing about the operator's permissions, and a screen may still have a tab that refuses (below).
- A badge that could not be counted is left out. `?badges=false` skips them.
- **User menu**: name, roles, organisation switcher (`GET /me/organizations`), my account, language,
  sign out.
- **Inbox**: `/me/notifications`, live through the stream. `/me/inbox` is another list; read both
  scenario documents before choosing.

**What every organisation shares (#222).** For an operator acting in one organisation of several, the menu's
`readOnly` names the screens that are read only, so keep no list. A write there answers 403 `organization.instance_only`, or a
key of its own ending in `_are_the_instances`. **What the flag does not say**, since the rest of the screen is theirs: on `shipping` only
the gift packaging, on `links` only the short links, on `inventory` all but the stock reasons, on `claims` all but the claim
reasons, on `forms` all but the questions; and the labels, which have no menu item. For the record, the read-only ones are `roles`, features, tax, shipping (gift packaging is theirs), redirects, menus, customer groups,
price lists, campaigns, currencies, places and packs, the order workflow, stock reasons, profile fields, terms documents,
upload policies, notification events, texts and reminders, wallet top-up amounts, content types,
vocabularies, spec forms, layout templates, and the labels themselves. **Not even read by them**, with the same 403: the whole of
`service-clients`, `instance`, `storage`, `webhooks`, `languages` and `messages` (their menu items are left out), and the tabs for notification channels, carriers and
broken addresses. The counts `memberCount`, `answerCount` and `assetCount` are absent for them: draw nothing, not zero.

### `global-search`

`GET /admin/search`: grouped hits, filtered by what the operator may see, each with an `adminPath`. A group's
`label` is in the request's language. Two groups are the shop itself: `settings`, whose `adminPath` is
`/system/settings?group=<group>&setting=<key>`, and `site_fields`, the fields of the pages a shop has one of
(its opening hours), `/content/entries/{id}?field=<key>`. **Open the group or the entry, scroll to that field and
focus it.** Both are found in every language of the instance, and a setting by what people call it as well; a hit is a name and
never a value. Offer the menu's own items beside them without a request: each has `keywords`. Where the helpdesk runs, `helpdesk_conversations` finds a
conversation by ticket number, subject, requester name, and the email or phone the conversation holds
(open its `adminPath`, `/engagement/helpdesk/{id}`, on the desk). A seller's operator never finds a
customer by an address the seller was not given: say "No results", as for anybody unknown.

### `saved-views`

Named filters per list, private or shared. The query is the list's own, so a view is the URL state.
Save it in the named shape `{ filters, sort, columns }`: a filter the list does not take, or a value it
refuses, is 422 `saved_view.filter_unknown` or `saved_view.filter_invalid` at `query.filters.<name>`.
`?withCounts=true` adds each view's `count` (at most 20 per page; `null` for the rest, on failure, and
for a report favourite): show it as a badge, and nothing where it is null.

### `bulk`

`GET /admin/bulk/{resource}/actions` lists the actions, each `label` in the request's language (`labelKey`, #20 D14) and with its `params`: draw the form from them (`orders:advance` offers the states an operator may set by hand in the workflow, #349, and no refunded one, #348: a refund is made on the order's own page; send a
value of `values` exactly as given). Then `POST` with `dryRun` first: it answers, per id, whether it would succeed and the refusal key, and writes nothing. Resources today include users,
entries, orders, coupons, media (delete, never forced), submissions, cases and case documents, UGC,
labels and customer groups. Stock is counted in bulk by a stocktake, and a balance is adjusted one
wallet at a time on purpose.

### `record-kit`

Panels for any record's page: field history with restore, timeline, remarks (internal notes) and
labels. They take a target type and an id. A history field with `valuesRecorded: false` was withheld:
say so, rather than "empty". A restore asks what an edit asks: 403, or 409
`history.value_no_longer_valid` when the old value no longer passes its rules.

- **Finding a change by value.** `POST /admin/history/search` needs `history:search`, which no role holds until
  somebody with `instance:manage` puts it in one. Leave the page out of the menu when the operator's
  capabilities lack it; a record's own history does not need it.
- **Labels.** `GET /admin/labels/records/{ownerType}/{ownerId}` lists a record's labels with
  `displayName` (the caller's language) and `canApply`; a record's detail and the lists of users, orders,
  entries, submissions, coupons, taxonomies, media, forms, spec forms, cases and posts carry `labels` and
  take `?label=<key>`; a detail's carry `canApply` too, so draw the cross only where it is true. A picker for one kind of record (a bulk action too) asks `GET /admin/labels/?ownerType=orders`;
  `ownerTypes` in the answer lists the kinds. `GET /admin/labels/` lists every label, also one kept for other operators
  (`canApply: false`): show it, disabled, since applying it is 403 `label.not_yours_to_use`.
  Who may use a label (`/admin/labels/{id}/operators`) is the instance's to see and set: 403
  `label.operators_instance_only` for an operator of one organisation (#222), so hide it there.
  `PATCH /admin/labels/{id}` renames a label and names it per language (`translations`); the key never
  changes. Experimental.
- **Timeline.** `POST /admin/timeline/{targetType}/{targetId}/nodes` records a step of a kind the record
  declares (`kind`, `type`, an optional `note` up to 1000 characters that never reaches the customer); an
  undeclared kind is 409. A second confirmation of one node is 409 `timeline.already_confirmed`.
  Experimental.
- **Remarks.** On a person, an organisation reads its own notes and the instance all. Deleting a remark deletes every answer under it, at any depth: say so before confirming.

### `form-kit`

`GET /admin/field-metadata/*` describes the fields of a content type, form, profile, setting or spec
form: control, group, rules, whether filterable or read-only. Build **one** dynamic form renderer on
it; entries, forms, profile fields and spec forms all need it. `GET /admin/field-metadata/option-sources`
(any signed-in operator) lists the sources a choice field's `config.optionsFrom` may name, each with a
`labelKey`: offer them by name, never as free text. A source of a module that is off is not listed.

Assist (suggestions) is experimental and needs a model vendor ([AI providers](#assistant)).
`GET /admin/automation/suggestion-quality`
shows, per action, calls, answers kept, edited, discarded and ignored, and the spend per kept answer:
`costs` per currency, and one figure in `currencyCode` that leaves `leftOutCurrencies` out (say so when
there are any). A
vendor that fails answers 502 `automation.provider_failed` (`details.errorClass`, never the vendor's
words): show it as "the service did not answer", and keep what was typed. Accepting an answer on a
**published** entry takes the page off the site until a person approves it in the review queue and publishes it (`accepted.unpublished`,
#258): say so before the press, and show the entry as a draft after it. Without `content.*.publish` it is 403
`assist.published_needs_publish` there: offer the text to copy instead.

## Phase 3: Dashboard

### `dashboard`

**Nav** `overview.dashboard`. `GET /admin/dashboard/?range=7|30|90` returns the operator's widgets
with data, `refresh=hard` skips the cache, `GET /admin/dashboard/widgets` is the catalogue of what may
be added, `PUT /admin/dashboard/layout` saves order, size (`S M L XL`), title, colour and config.

- Render by `kind`, not by key, so that a module's new widget appears without panel work: a stat, a
  time series, a list, a status, a feed. Show an unknown kind as a plain box.
- One widget may fail (`error: true`) or be stale (`stale`, `cachedAt`) while the rest are right.
  `unavailable` names placements of the saved layout that could not be shown.
- `configSchema` in the catalogue is enough to build each widget's settings form: its properties carry
  `label`, `description` and `options` in the request's language, as a report's filters do.
- Titles, descriptions, the catalogue's `categories` (the picker's headings, in order) and a tile's
  fixed row labels come in the request's language (#20 D14), and so do a stat's `deltaLabel` and the
  `label` of a status's checks. A `titleKey`, `descriptionKey` or
  `labelKey` of null marks a literal: a tile's own title, or a module's widget with no message.
- Today there are sales, orders, wallet, tax, users, content, translation, leads, cases, UGC,
  security, audit and system widgets, and, where the helpdesk runs, its three under `helpdesk.desk`
  (`helpdesk.open`, `helpdesk.unassigned`, `helpdesk.mine`): each operator's own desk badges, so two
  agents see two figures; a click opens the desk on that view.
- `activity.audit_feed` shows what the audit list shows the same operator: the acting organisation's
  entries, and every entry at the root. Show `actionLabel`, which is in the request's language; `action` is the code.
  An event names its actor (`actorName`), and its target (`targetName`) when that is an operator: a customer
  is not named to somebody who may only read the log.
- `system.readiness` gives each check's `latencyMs`.
- The sign-in tiles (`security.recent_logins`, `security.failed_logins`, `security.lockouts`),
  `system.readiness`, `system.notification_failures`, `system.model_spend` and `kernel.realtime` are the
  instance's. For an operator acting in another organisation they are in no catalogue and on no board
  (by key, 404), and come back when they act for the instance. The `system.notifications` badge is left out
  in the same way.
- The sales widgets say `unit: "minor_units"` and `currency` (the instance's default; with none set, the only
  one that settled): format with it, and label the figure with it. `byCurrency` has a figure, or a line, for
  each currency. When `currency` is null and `byCurrency` is not empty there is no one figure: show those
  side by side, never added. A stat with a `delta` also has `percent` and `direction`; a null `percent`
  means the window before was zero.
  `orders.recent` items carry their own `currency`. A layout saved with no tiles stays empty.

## Phase 4: Settings and everything configurable

### `settings`

**Nav** `system.settings`. Grouped by `group`, rendered by `type` (text, number, boolean, URL, email,
phone, image, select). `overridable` and `overridden` describe an organisation's override, and
`DELETE …/override` returns it to `instanceValue`. `isPublic` settings reach `GET /config/`. Send the
`version` read with a change ([foundation.md](foundation.md#writing)). A body naming another `group`
than the row's is 422 on `group` (`settings.group_cannot_change`), and a declared key filed under a
group with another guard 422 `settings.key_belongs_to_its_group`; `i18n_active_locales` must be a list of known codes that holds the default.
The list answers `groups`, the headings to show, in the request's language; a label, an option's label
and a heading carry `labelKey`, null for the operator's own words (#20 D14). Send `label` only when the
operator edits it: a label sent back as read is not written.
A setting with `isSecret` has no value to show: draw "set" or "not set" from `isSet`, an empty box to
type a new one, and "clear" only where `clearable`; leave `value` out of the change to keep it (#349).
`best_selling_window_days` (group `commerce`, 1 to 365, 90) is how many days of paid orders the shop's
`best_selling` sort counts; a change shows within the hour (#65).
`order_number_format` (group `commerce`) is a choice of two: `digits`, the default, eight random digits; and
`sequence`, `<prefix><year>-<count>-<five characters>`. It applies to orders placed after the change; a number once
given is kept. Draw `order_number_prefix` under it, and only while `sequence` is chosen: a number of digits has no
prefix. Do not sort orders by `number` to see them in time order, and do not cut a number into parts: sort by
`createdAt`.

### `features`

**Nav** `system.features`. Switches with dependencies (`dependsOn`, `dependents`) and a `core` flag for those that stay on. Warn
before switching one off: its routes become 404, and navigation must be read again. A refused row of
`PUT /admin/features/` carries `errorKey` and `details` (`dependents` or `dependencies`): name them.
Labels, descriptions and `groups` (the headings, in order) come in the request's language (#20 D14).

### `roles`

**Nav** `people.roles`. Roles, their capabilities, and how many accounts hold each (`userCount`); which accounts is not
answered, and an account's own page shows its roles and until when (a grant may end). `level` ranks
them; a system role is marked. Show a role by `label` and edit `name` (the same for `localizedDescription` and `description`),
on an account's page and in the explanation too. `permissions/explain` is a good "why can't they?" tool here. A system
role's name and description are editable, its `level`, `sortOrder` and grants are not (409
`role.system_role_edit_would_be_undone`): disable those controls. A role still held is deleted with
`reassignTo`, which moves its members and the open invitations to it in the same step (#260); each moved grant keeps its end date and a lapsed
one is not moved. Both that move and taking `memberships:manage` out of a role are 409
`organization.would_leave_no_administrator` when an organisation would be left with no undated administrator:
name the ones in `details.organizations` (at most 20, `details.total` in all), each a link to its members (#301). Handing out a role is 403 when it carries a capability the operator lacks, or when
the operator does not outrank what the account keeps. Name a capability by its `label`, in the
request's language (`GET /admin/roles/capabilities`, #20 D14); `labelKey` null means a module named
none, and the label is the key.

### `organizations`

**Nav** `people.organizations`. Organisations, members, invitations, storefront keys. The storefront key identifies, it is not a
secret. Changing a member's status, end date or removal is 403 unless the operator outranks the member's
role there. An organisation's `key` and `status` are changed by a platform administrator only (403
`organization.platform_admin_required`): show them read only to an organisation's own administrator.
`status`, `expiresAt` and `roleId` of a member are written together or not at all. Giving a member a role,
or inviting into one, is also 403 `role.cannot_grant_capability_you_lack` when the role carries a capability
the operator does not hold where they are acting (`params.capabilities` names them): fill the role picker from
`GET /admin/organizations/{id}/assignable-roles`, read with the same `X-Organization` as the change (#249, #302, #349); show `label`.
Removing, suspending, demoting or dating the organisation's last **undated** administrator is 409
`organization.would_leave_no_administrator`, even while another holds the role until a date: an administrator
with an end date does not count (#250). Say so beside an end date set on an administrator. The same key answers
from `roles` and `users`, where an act on the role or the account would have the same effect (#301).

**Teams** (`/admin/departments`, `departments:manage`, experimental) is a tab of the acting
organisation: its departments by order, each with its member count; create (a lower snake case key,
a name per language), rename, deactivate, delete. Delete is refused with the count while a record
still refers to the team (409 `department.in_use`): offer deactivation instead. A team's member list
shows leads first and marks a member whose membership has lapsed (`inForce: false`); the picker
offers only active members of the organisation, and removing someone from a team leaves their
membership. Removing a member from the organisation takes them off its teams.
Deactivating a team that still holds open helpdesk conversations is refused with the count (409
`department.has_open_work`, #182 C8): offer a picker of the organisation's other active teams and
send its id as `reassignTo` with `isActive: false`; the conversations move there in the same write.

**Members who reach the back office** (#181): an invitation whose role grants something opens `/admin` to the
person, for that organisation only. The member list should say so beside the role, and removing, suspending or
ending the membership warns that it also closes their back office when nothing else reaches.
`organization_members_reach_admin` (Settings, security, per organisation too) turns it off. An invited operator
with no `X-Organization` holds nothing: the shell should open on their organisation (`GET /me/organizations`),
not on root.

### `notifications`

**Nav** `system.notifications`. Channels (the form comes from `configFields`; a secret is never
returned: leave it out of the PATCH to keep it, and ask for it again when a field it belongs to, such as
SMTP's `host`, changes, which is otherwise 422), verify and test; events
with their channels, order and fallback steps; templates per channel and language with preview, reset
and test send (the preview's `collapseKey` is declared for a push and never filled: it is set at send); reminders. **Test send delivers for real.** An event's test takes `{channelKind, audience}`: a "Test" on each route sends its own, and one on the event sends none (#358).
An event's `label` and `description` come in the request's language, with `labelKey` and `descriptionKey` (null
for a row the code no longer declares); every response that returns an event does so, the PATCH and route
echoes included. The description says what sends the message and who receives it: show it beside the switch,
where an operator decides (#212). `groupLabel` names the event's group on its own page. The list's search
matches the English label (#20 D14).

- **Name a provider by its `localizedLabel`**, never by `type` (#210). A kind with `featureOff` cannot have a
  channel until that feature is on: show it disabled, with a link to the feature. The inbox has no
  `configFields`: its form is a name, and `config` is `{}`. A new instance starts with one, "In-app inbox", answered in the reader's language until somebody renames it (sending that same name back renames nothing); an upgraded one has it switched off, for the operator to switch on.
- **Build the channel form from `GET /admin/notifications/providers/`**: per channel kind, each provider's
  `configFields` (`kind` text, secret, number, boolean or select; `required`, `min`/`max`, `options`,
  `pattern` with `patternMessageKey` for the sentence to show, `labelKey`, `scopesSecret` for a field
  that decides where a stored secret is sent). Start a new form with `default`, draw a text area for
  `multiline` (a secret's too), and draw a field with `currencyKey` as money of the currency that
  field holds. A value outside them is 422 on that field. An optional
  field is cleared with `null` (or `""` for text). Each kind's `limits` (`bodyMaxChars`, `smsParts`,
  `buttonsMax`, `buttonDataMaxBytes`, null where nothing is enforced) drive a counter in the template
  editor. `health.lastError` is a message key, not the provider's text.
- **Templates**: `variableInfo` (`name`, `labelKey`, `example` or null) labels the variables in the
  order of `variables`. An audience the event is not sent to, and a consent-gated text without its
  unsubscribe variable, are 422. Reset restores the copy of the kind.
- **Patterns the order, stock and account texts need.** On a gateway that sends approved patterns, these events
  go as a pattern or not at all (`smsForm: "pattern"`, seeded; the text route itself is seeded off).
  Switched on with no pattern bound for the event and the recipient's language (or the instance's), each
  text is a `FAILED` delivery whose `error` and attempt name the reason (the event "is sent as a
  pattern and none is bound on this channel"), never a silent skip. Show, on the channel's pattern
  list, which of these have none yet. Register the pattern at the gateway, then bind it
  (`PUT …/channels/{id}/patterns`), each of its parameters fed by one of the event's variables (the
  instance's name is not a variable: write it into the pattern's text):

  Amounts, dates and words arrive in the text's language, and a parameter with no value as `-`.

  | Event                     | Variables a parameter may take                                            |
  | ------------------------- | ------------------------------------------------------------------------- |
  | `order.confirmation`      | `orderNumber`, `formattedTotal`                                           |
  | `order.edited`            | `orderNumber`, `summary`                                                  |
  | `order.handed_to_courier` | `orderNumber`, `courier`                                                  |
  | `order.shipped`           | `orderNumber`, `trackingCode`, `courier`, `estimatedDelivery`             |
  | `order.out_for_delivery`  | `orderNumber`, `trackingCode`                                             |
  | `order.delivered`         | `orderNumber`                                                             |
  | `order.cancelled`         | `orderNumber`, `refundNote`                                               |
  | `order.state_changed`     | `orderNumber`, `stateName`, `stateKey`                                    |
  | `order.withdrawal`        | `orderNumber`                                                             |
  | `order.placed`            | `orderNumber`, `formattedTotal`                                           |
  | `order.refunded`          | `orderNumber`                                                             |
  | `claim.raised`            | `claimNumber`, `orderNumber`, `reasonName`                                |
  | `claim.received`          | `claimNumber`, `orderNumber`                                              |
  | `claim.finalised`         | `claimNumber`, `orderNumber`, `formattedRefund`                           |
  | `claim.rejected`          | `claimNumber`, `orderNumber`, `rejectionReason`                           |
  | `timeline.node_confirmed` | `reference`, `stepLabel`                                                  |
  | `reservation.expiring`    | `title`, `reference`, `expiresAt`, `hoursLeft`                            |
  | `inventory.back_in_stock` | `product`, `shopUrl`, `leaveUrl`, `unsubscribeToken`, `productId`, `path` |
  | `account.welcome`         | `firstName`                                                               |
  | `auth.new_device`         | `at`, `ip`, `device`                                                      |
  | `invoice.overdue`         | `documentNumber`, `orderNumber`, `formattedTotal`, `dueDate`, `ageDays`   |

  An account with a phone and no email hears of itself only by text (#356): the last three, each off until
  switched on. Say beside `auth.new_device` that it is one text a day and account at most, whatever the number of
  devices, and that a sign-up by phone sends it beside the welcome.

  An event's switch in the list follows `isEnabled` and nothing else. Where it is on and no route has `isEnabled: true`,
  put the mark "Every route off" beside it: nothing is sent, and the switch is not why. `order.placed` and
  `order.refunded` start like that, the email's and the inbox's routes included (#69, #358).

  A gateway without patterns sends the written text. An operator who wants free text on a pattern
  gateway sets the event's form to `either` or `text` (`PATCH /admin/notifications/events/{key}`).

  Where an operator switches the text route of one of these events on, the panel says: "This text is
  sent as an approved pattern. Bind one on each pattern gateway, or set the event's form to `either`
  to send free text." The form is `pattern` because a free text refused by a pattern gateway is the
  more expensive mistake, and the route stays off until an operator turns it on.

- **Refusals to expect**: switching off an event of a mandatory group, or the last enabled route of any event that is on, is 409
  (`notification.event_mandatory_cannot_switch_off`, `…event_last_route_cannot_switch_off`). Where the group is not
  mandatory, offer to switch the event itself off instead (#270). Switching an event on while none of its routes is
  enabled is 409 `notification.event_without_route_cannot_switch_on`: enable a route first. Removing
  the last pattern of an event sent by pattern is 409 `notification.pattern_last_of_pattern_event`; a
  repeated step is 422 and two appends at once 409; a test of a template the contract refuses is 422
  `notification.test_template_refused`. A channel's test goes to the operator's own address for that
  kind; one they cannot be reached on is 400 `notification.test_send_*`.
- **Chat bots**, where the opt-in `chat_bots` module runs: a bot's webhook (a rotation each time; 502
  `chat_bots.webhook.refused` when the messenger refuses, and the old secret stays; 502
  `chat_bots.webhook.unanswered` when its answer was lost: updates still come in, offer "Try again") and the updates it
  could not place, a payment first among them. Statuses include `UNHANDLED` (no handler for the
  messenger) and `SETTLED`. On a `FAILED` or `KEPT` update offer **Retry** (`POST …/updates/{id}/retry`,
  queued again in the chat's order) and **Settle** (`…/settle`, closed as looked at), both
  `notifications.edit`, audited, and 409 for any other status. Experimental.

The **delivery log**
is `GET /admin/notifications/deliveries/` (by event, channel kind, status, account and date) and
`GET /admin/notifications/deliveries/{id}` (each try, with its cost and whether the gateway confirmed it).
The address is masked and there is no message in it; it is the instance's outbox, so an operator acting in
another organisation gets 403. There is **no resend**: the text to send is not kept, and a code must
never be sent again. Experimental.

### `security`

**Nav** `system.security`. The whole page is the instance's: `GET /admin/navigation` leaves the item out for an
operator acting for one organisation, and every operation here is 403 `security.instance_only` to them. Show the
page only when the menu has the item, and read the menu again after a switch of organisation.
Sign-in attempts, sensitive actions, address blocks (a chart of `daily` from the overview). A block
needs an expiry; show the address before confirming. 409 `ip_block.must_confirm` is a second question:
ask it in the words of `details.reasons` (`own_address`, `very_wide`) and repeat with `confirm: true` (#349). An address that is not IPv4 or IPv6 is 422 on
`address`; a block lifted twice at once is 200 and 409. An automatic block of an IPv6 client covers its whole /64; an operator's covers
the one address typed, so for an IPv6 address offer its /64 as the range (#352).

### `documents`

**Nav** `system.documents`. Versioned legal texts with publish. A published version is not edited:
make another. Publishing one dated before a version that already took effect is 409
`documents.version_never_in_force` (#349): ask for a later date or none. A version carries its `id`, which an order's `agreedTerms.versionId` names: the order page
opens the text it was placed under from here. The setting `checkout_terms_document` names the document
a checkout agrees to.

### `profile-fields`

**Nav** `people.profile_fields`. Extra fields on a person, with deactivate beside delete. A row says how many people answered it
(`answerCount`): above zero it can be deactivated and not deleted. A text field
takes `config.pattern` (at most 200 characters); one that does not compile is 422
`profile_field.pattern_invalid`. It also takes `config.checksum`, a check digit its answer must pass
(`luhn` or `mod11_descending`, offered as a choice); another is 422 `profile_field.checksum_invalid`. Making a field unique over answers that collide is 409
`profile_field.existing_values_collide`.

### `assistant`

**Nav** `system.assistant`, for whoever acts for the instance alone. The model vendors that translation, suggestions and
image descriptions work through. **Model vendors** are configured with
`/admin/automation/providers` (`settings.*`, the instance's operator only: 403
`automation.providers_are_the_instances` otherwise). Draw the form from
`adapters` of that list: for each purpose the adapters there are, each with its `credentialFields` and
`settingFields` (label, hint, type, range, default), and `settingFields: null` for one that declares
nothing. `openai_compatible` is the one for an ordinary OpenAI or OpenRouter key. `pricePerMillionMinor`
is in `usageCurrency` of the same answer. Credentials are write-only, `settings` is replaced whole, and a
vendor is enabled only once every credential and required setting is present (422, by field). **Test** is
`POST /admin/automation/providers/{id}/verify`, for a row that is off as well: it is always 200, with
`ok`, or `blockedBy` (nothing was sent) or `reason` (the vendor was asked), and `error` in words. Say
before the press that the service may charge for it where the adapter is `metered`; `billed` says whether
it did.

### `upload-policies`

**Nav** `system.upload_policies`. Types, sizes, privacy and renditions per use; each row says how many files it accepted (`assetCount`). `simulate` tries a description of a file;
`regenerate` rebuilds renditions, and is audited (`upload_policy.regenerate`); the single read's `regeneration` says how the last rebuild stands (`queued`, `running`,
`done` with `counts`, `failed`; null when none is remembered): show it beside the button and read again while it runs. A rendition takes `fit` (`cover`, the default, or `contain`) and
`format` (`webp`, the default, `avif`, `jpeg`, `png`; not with `fromVideoAtSec`), and `quality` (1 to 100; empty is the encoding's
own: 75, 55 or 82; not with `png`). The field `renditionSet` is replaced whole: send every size. After a change of it, offer the rebuild. A private policy whose
files would land on a public location, the default one included, is refused
(`upload_policy.private_on_public_target`): see [storage](#storage).

### `storage`

**Nav** `system.storage` (`storage.view`; changes need `storage.config`, from `storage:configure`). Read
`GET /admin/storage/status` first: the active and private locations, every location with whether it
answered, whether anything configures it (`configured`: false is a name only rows, a rule or a setting mention; do
not show its `source`, say that its configuration has to come back), how many objects of each kind it holds and which upload rules point at it (`uploadPolicies`), and rows that name no location yet (zero after an
upgrade). Locations set here are S3-compatible; the credential is write-only (`credentialsSet`, a
fingerprint). Send `revision` with a change. A location that holds objects keeps its endpoint and
bucket and cannot be removed: say so before the operator types. A key id and its secret are sent
together (400 `storage.credentials_pair`); a location that receives private files cannot be declared
publicly readable (409 `storage.location_receives_private_files`); removing one that is the active,
private, fallback or mirror location or a rule's target is 409 `storage.location_in_use` (`details.by`:
`active`, `private`, `fallback`, `mirror`, `upload_policies`), one a migration that is not over names (its
bucket, endpoint and public flag are held then too) 409 `storage.location_in_migration` (link to the migration), and one rows still name 409 `storage.location_holds_objects`. One named in `formerMirrors` is 409
`storage.location_keeps_copies`: show its sentence as a warning with a box to confirm, and send `?forgetCopies=true`. A name
that is `configured: false` and in `formerMirrors` is forgotten by the same call, so offer it there too. **Test** answers which of write,
look up and delete failed; show `put.error` etc. as the store said it. **Private location** takes a
private location or null (follow the active one); a public one, or null while the active one is public,
is 409 `storage.private_location_public`. The active location has no control here: it changes when a
migration between locations completes. Only an operator acting for the instance reaches this screen
(`storage.instance_only` otherwise). Design: [D-010](../decisions/D-010-storage-locations.md).

**Fallback** and **Mirror** (`storage.config`) each take a location other than the active one, or null.
Say what each does next to it: the fallback answers reads a location is missing (counted, logged), and
the mirror repeats every write and delete from then on, never copying older files. Before switching it off,
say that its copies stay there: the location joins `formerMirrors` in the status, and a file deleted later is
deleted there too. The active location
is 409 `storage.window_location_invalid` for either, a public mirror 409 `storage.mirror_public`. **Migrations** (`storage.process`,
from `storage:migrate`): a form with source, target, "count only" (`dryRun`) and "switch to the target
when done" (`activate`; dropped from a dry run). Offer the dry run first and show its per-kind counts
(`tables`). One runs at a time: 409 `storage.migration_in_progress` shows the running one. The start's
other 409s each need a sentence of their own: `storage.migration_same_store`,
`…migration_private_to_public`, `…migration_unrecorded` (rows that name no location),
`…migration_activate_not_active` and `…migration_activate_public`. `GET /admin/storage/migrations` is the
history, newest first, by cursor. Poll `GET /admin/storage/migrations/{id}` while it is `QUEUED` or
`RUNNING`, and show:

- rows moved of `rowsTotal`;
- rows taken again (`rowsSkipped`), rows failed (`rowsFailed`) and `lastError`;
- objects and bytes copied (`bytesCopied` is a decimal string).

A migration that failed on a row did not activate. One that activated and then failed or was cancelled
in its last sweep has already switched: `activated` (null where nothing was) names the active and the private
location before and after, `policiesRepointed`, and `fallbackOff` and `mirrorOff` where it switched one off. Show
it beside the status, whatever the status is. **Cancel** ends a queued one at once and stops a running one between rows (409
`storage.migration_not_running` once it ended). **Remove the source's copies** (`storage.destroy`)
appears on a migration that ended (`COMPLETED`, `FAILED` or `CANCELLED`), was not a dry run and has no
`sourceDeleteRequestedAt`; otherwise it is 409 `storage.migration_not_completed` (whose message names the
status in the viewer's language, #221) or
`…source_deletion_requested` (and `…migration_unrecorded` while rows name no location). It removes only what this migration moved and the target still holds.
Confirm it by typing the source's name. A 409 `storage.source_in_use` names what still points at the
source (the active, private, fallback or mirror location, or an upload rule).
The removal may finish later than the 202 (#178): it first moves the rows written to the source
after the migration's last pass, and keeps any file written there in the last hour, which an hourly
job then settles. Show "removing" until `sourceDeletedAt` is set, with `sourceObjectsDeleted` so far.

### `currencies`

**Nav** `system.currencies`. Currencies and rates. A minor unit does not change while amounts depend on it.
The default must be active (422 on `isDefault`, `currency.default_must_be_active`); a code that exists
is 409 `currency.already_exists`. There is one default: of two made at the same moment the second is 409
`currency.default_changed`, so read the list again (#348). A rate is a plain positive decimal (422 on `rate` otherwise).

### `divisions`

**Nav** `system.divisions`. Countries to cities, as a tree with move, reorder and translation. Show
`displayName`, edit `name`, fill the translation form from `translations` (by language; one that is absent has none), and open a row only when `childCount` is above zero. A place a
shipping zone lists is not deleted (409 `geo.named_by_shipping_zone`, naming the zones); a move onto a
name taken at the new parent is 409 `geo.sibling_name_taken`. A reorder may list some siblings: the rest
follow. A refusal that names a level (`geo.level_not_deeper`, `geo.sibling_name_taken`) names it in the
viewer's language: show `error.message` as it is (#221).

- **Search** (`GET /admin/divisions/search`) matches any part of any name in any language, and folds
  how a name is written (Arabic or Persian letters, a space or a ZWNJ, digits, accents). Show each hit
  with its ancestors.
- **Retired** filter: `isActive=false` on the list and the search. A retired row is drawn muted, with
  a "Retired" badge.
- **Retire / Restore** on a place: `PATCH /admin/divisions/{id}` with `isActive`. Retiring keeps every
  address, zone and promotion that names the place; say so in the confirmation. Offer it where a
  delete is refused with `geo.named_by_shipping_zone`.
- `sourceKey` and `packKey` are shown read-only, as where the row came from (a pack, an import). The
  list filters on `packKey`.
- **Address depth**: show the `address_division_depth` setting (Settings, General: Province, City or
  Neighbourhood) at the top of the tree, with a link to change it. It decides how far down the
  address form and the address check ask; a place with nothing active below it always passes.
- **Place required**: beside it, the `address_division_required` setting (Settings, General, a
  switch, off by default). Off: an address may name its place, and one with only text is saved. On:
  an address must name a place down to that depth, wherever its country's tree reaches it (else 422
  `geo.division_required` on `divisionId`); a country whose tree stops above the depth is never
  asked. Say so beside the switch, and warn that clients sending only text are refused once it is on.
- **Packs tab** (`GET /admin/division-packs`): one card per pack the image carries, with its title,
  country, levels, place count, licence, attribution (shown wherever its places are listed, when it
  has one) and sources with the day each was read. Its install shows the installed version and status
  (`INSTALLING`, `INSTALLED`, `FAILED` with `error`, `UNINSTALLING`); poll `GET
/admin/division-packs/{key}` while a job runs.
  - **Install** (`POST …/{key}/install`, 202), and **Update** when `install.updateAvailable`: the
    same call. A pack that `requires` another is disabled until that one is installed
    (`division_packs.requires`).
  - **Uninstall**: first `POST …/{key}/uninstall?dryRun=true`, and show its counts — how many places
    are deleted, and how many retired because an address, a zone, a promotion or an operator's own
    place still needs them, and `namesKept`: say that the names this pack gave the country's
    existing provinces are kept. Then the same call without `dryRun` (202). Refused while a pack that
    requires it is installed (`division_packs.required_by`).
  - `division_packs.busy` (409): a job is already running for the pack; keep polling.
  - A `FAILED` install with `install.conflicts`: list every place (the pack's row, the place's
    name and level, and `heldBy`, the key holding it: `custom:…` is a spreadsheet's, say "From a
    spreadsheet"). Offer **Take them over** (`POST …/{key}/install?adopt=true`) when every one is a
    spreadsheet's: they keep their names, and later versions leave them as they are. Another pack's
    place is never taken over.
  - The gate is `division_packs.*`, reached by `settings:manage`.
- **Import places** (a link to the Imports screen with `geo.divisions` chosen): an operator's own
  places from a spreadsheet, with the template and the [sample](../imports/divisions-sample.csv). A
  place it wrote shows `sourceKey` `custom:<key>`; say "From a spreadsheet". **Export places** is the
  export `geo.divisions` (`divisions.export`), which reads back as "nothing to change".

### `payment-methods`

The instance's only (#222): an operator acting in one organisation of several has no menu item, and a direct
link answers 403 `payment.methods_instance_only`. Say that it is worked from the instance's own organisation.

**Nav** `commerce.payment_methods`. Offline and gateway methods, with restore after delete. Credentials are write-only.

- **Build the method form from the provider's descriptor.** `GET /admin/payments/methods` answers
  `providers[]`, each with `labelKey`, `label` and `localizedLabel` (the same word, in the request's language), `credentialFields` and
  `settingFields`: every field with `key`, `labelKey`, `label`, `required` and `type` (`text`,
  `multiline`, `url`, `boolean`), or `null` for a provider that declares none. Render credential fields
  as secrets under `credentials` and setting fields under `settings`; never hard-code a gateway's form.
  The instance declares fourteen redirect gateways beside the card and offline providers. Where
  `supportsRefund` is false, say beside the provider "refunds are paid by hand".
- A method's own `credentialFields` names the credentials it holds, never the values. An empty string
  keeps the stored value. Something shaped like a credential in `settings` is 422
  `validation.credential_in_plaintext_settings`.
- **A method missing a required credential or setting is saved but not offered to payers.** Mark such a
  method "incomplete" beside "enabled" when `configured` is false, and point at its `missingFields`
  (`credentials.<key>`, `settings.<key>`).
- A provider's `registrations` says what the shop registers with the gateway first (`server_ip`,
  `callback_domain`): show it as a step of the form. `null` means not known, so say nothing.
- `?trashed=true` answers only the trashed methods; its `total` is the count for the trash tab.
- A provider and `isOffline` that disagree are 422 on `isOffline` (`payment.offline_provider_mismatch`);
  a currency the instance does not list is 422 on `currencyCodes`.
- None of the redirect gateways refunds through the gateway (`payment_gateway.refund_not_supported`).
  Say so on the method: the shop sends the money back itself and records it; an order paid through one reads `refundSupported: false` ([orders](#orders)).

### `shipping`

**Nav** `commerce.shipping`. Carriers, zones, methods, rates, delivery windows and slots. See
[shipping.md](../shipping.md).

- **Build the forms from `GET /admin/shipping/descriptors`** (experimental): every rule type with the
  fields of its `config` (an amount says `currency: "order"` and, in `currencyKey`, which field beside it may name
  another currency; `source` says what a field's values are the keys of, for a picker; `bound` which end of a band a
  number is; `suggested` a value to start from), every carrier provider with its `configFields` (the notification
  providers' shape; `null` when it declares none), and `lists.productKinds` and `lists.timeZones`. A
  rule's `collections` are entry ids, not curated collections.
- A rule field that is not a whole number is 422 `shipping.rule_field_not_whole`, a key the rule does
  not read 422 `shipping.rule_field_unknown`, at the field (`rules[0]…`). A carrier's `settings` are an
  allow-list where its provider declares them.
- **The methods list**: "price from … in N zones" is `priceFrom` (one per currency, never added or compared) and
  `zoneCount`; the "no price" chip is `notOfferedReason: "no_price"`, and `offerable: false` with any other reason is
  the "never offered" warning. `pricedBy: "rules"` has no "from": say that the price depends on the basket.
- A shipping zone has a fixed `key`, as a tax zone has: name the shipped ones (`european_union`, `home_country`) in the
  reader's language by it, and show any other by its `name`. A create may send one; left out, it is written from the name.
- A zone, a method and a rate are each read by id (experimental). A method's read carries `uses` (what
  its delete takes with it; deliveries still to come refuse it, 409) and `rulesPreview` (the fee after
  each rule for a sample parcel; `replacesRunningFee` flags a rate rule that does not build on the fee before it): show
  both. Rates filter by `methodId` and `zoneId`. A method or a slot with a live booking for today or
  later is not deleted (409 `shipping.method_booked`, `shipping.slot_booked`).
- A slot takes `weekdays` (1 Monday to 7 Sunday, empty for every day). A window's `closedWeekdays`
  still counts 0 Sunday to 6 Saturday: label both.
- **Gift packaging tab** (`/admin/gift-packaging`, the same `shipping.*` capabilities): the shop's
  wrappings, each a key, a name (or a `nameKey`), a picture, a position, on or off, and one price per
  currency. Edit the prices as one row per currency: a `PATCH` with `prices` replaces the list. Show
  `missingCurrencies` beside each option: the active currencies it is not offered in. A repeated or
  unknown currency is 422 at `prices`, a key taken 409 `gift_packaging.key_taken`. Switching one off takes it
  out of the baskets that chose it, which are told on their next read; removing it turns the wrapping
  off in those baskets, never moving them to another option. Placed orders keep their packaging line. See
  [the journey](../journeys/10-promotions-tax-shipping/gift-packaging.md).

### `tax`

**Nav** `commerce.tax`. Classes, zones, rates, a customer's tax profile, VAT id check; `resolve` shows which rate applies and
is worth a small calculator; its `userId` takes the acting organisation's people, and another is 404 `user.not_found`
(#348): choose from the customers' list. A class, a zone and a rate are each read by id; a rate is retired by `isActive` or an end date;
a zone no rate names is deleted (`DELETE /admin/tax/zones/{id}`).

- **A class is retired** with `PATCH` and `isActive: false` (the default class cannot be: 409
  `tax.default_class_required`). A retired class stays on what names it, and a product that does not
  have it yet is refused it (422 `tax.class_inactive` on `tax_class`): grey it out in the product's
  picker. **A class nothing names is deleted** (`DELETE /admin/tax/classes/{id}`, experimental); while a
  rate, a shipping method, a product (one in the trash is told apart, as `trashedProducts`) or a sale
  config names it the answer is 409 `tax.class_in_use`, whose message says which and how many and whose
  `details.uses` holds the counts to link by. Offer "retire" beside "delete".
- **A rate made by mistake is deleted** (`DELETE /admin/tax/rates/{id}`, experimental); to change a
  rate from a date on, end it with `validTo` and add the next. Overlapping rates are 409
  `tax.rate_overlap`.
- Writing a zone and deleting a rate are the instance's: an operator acting for one organisation is
  403 (`tax.zones_are_the_instances`, `tax.rates_are_the_instances`). One zone is the default; making
  another one the default demotes it, and taking it off with nothing in its place is 409
  `tax.default_zone_required` (#269): offer "make another the default", not a switch to turn off.
- A customer's exemption (`taxExempt` and its reference, date and note) needs `users.tax_confirm.create`
  beside `users.edit`: 403 `tax.exemption_needs_confirm_capability` otherwise. Show those fields read
  only without it.
- A class of kind `ZERO` or `EXEMPT` holds no rate above 0 %: 422 on the rate, and 409
  `tax.class_still_charges` when a class is turned into one.
- `GET /admin/tax/rates?classKey=&zoneKey=` with a key that names nothing is 422.

### `order-workflow`

**Nav** `commerce.order_workflow`. States and transitions of an order. Behaviour follows a state's flags, not its key: show the flags.
Show a state by `label` and edit `name`; show a transition by `localizedLabel` and edit `label`. Renaming a built-in state sends
`nameKey: null`: with the key kept, customers go on reading the built-in word.
Offer a transition only the `effects` the read returns: one the instance does not know is 422
`order_workflow.unknown_event` on that column. Each of `problems` carries `message`, the problem in the
viewer's language: show it as it is, and use `code` and `detail` only to point at the state or move (#221).
Two moves every draft needs cannot be removed or pointed elsewhere (#348): the one to the initial state, and
`abandon_draft` to a cancelled one. That is 409 `order_workflow.draft_move_required`, naming the `move`.
See [order-workflow.md](../order-workflow.md). `effect.issue_invoice` decides whether a paid order can be edited: on
`settle_payment` it cannot, on `hand_to_courier` it can. Say so where that key is moved.

### `service-clients`

**Nav** `system.service_clients`. Machine accounts and keys. A key is shown once. Experimental. A client is retired by `status: DISABLED` and a key by revoking it; there is no hard delete. Each of `availableScopes` is named and described in the viewer's language (`label`,
`description`; #221). See [service-clients.md](../service-clients.md).

### `webhooks`

**Nav** `system.webhooks`. Endpoints, subscribed events, deliveries with resend, secret rotation, test. A secret is shown once.
Experimental. See [webhooks.md](../webhooks.md). The event picker lists what `GET /admin/webhooks/events` answers, and
draws no list of its own: it now includes the events a shop's front end rebuilds its pages on (entries, and the rest
of [that table](../webhooks.md#the-events-a-storefront-rebuilds-on)), each with its description and payload.

### `links`

**Nav** `content.links`. Redirects, a report of not-found addresses (turn one into a redirect), link checks, short links with
clicks and a QR code. A short link's `expiresAt` in the past is 422 `short_link.expiry_in_past`, and its
QR needs a live target.
A redirect of kind `address` covers every old address of the type or the vocabulary in `appliesTo` (#304): show
"Old addresses of Product" (`appliesTo.name`, or its `key` when `name` is null because it was deleted) and not its `sourcePath`, link to the type or the vocabulary by `appliesTo.id`, and offer pause, note,
status and delete only; its addresses are 409 `redirect.address_rule_follows_its_pattern`. Filter by
`matchKind`.

### `instance`

**Nav** `system.instance`, `system.retention`, `system.realtime`. Version and modules, the queues with their failed jobs and a retry,
extension points, retention rules with a dry run (each links to the setting `settingKey` names; null is "fixed"), live connections. The queue reads answer 503
`system.queues_unavailable` when the queue store does not answer: say so, not "no failed jobs".

**Purge now** (`POST /admin/retention/purge`) runs every registered purge at once, as the schedule does.
It needs `settings:manage`, a fresh step-up whatever the instance's policy, and the instance's operator;
the rows it deletes are not restored. Show the dry run first and confirm. It answers `rows` (`key`,
`model`, `windowDays`, `cutoff`, `deleted`) and `totalDeleted`; 409 `retention.purge_running` means a
purge (this or the schedule's) is running and nothing was deleted.

### `languages`

**Nav** `system.languages`, developer tier (`locales:manage`); an operator acting inside an
organisation is refused (`locale.instance_only`). One row per known language: its own name
(`nativeName`), drawn right to left where `direction` is `rtl`, where it comes from (`source`), a
switch for `enabled`, a mark for `default`, and `catalogueCoverage` as a share with its units. Save
sends both at once, `PUT /admin/i18n/locales` `{enabled, default}`, and redraws from the answer.
Before a new default is saved, call `GET /admin/i18n/locales/impact?default=xx` and show
`withoutLocale` of each type ("312 of 480 entries have no Persian version") in the confirmation; it
does not refuse. Say on the screen that switching a language off deletes nothing, and that `fallback`
(`en`) answers every missing message whatever is enabled. Journey:
[languages](../journeys/04-instance/languages.md).

### `messages`

**Nav** `system.messages` (`messages:manage`, which the developer and the super-admin hold); an
operator acting inside an organisation is refused (`message_override.instance_only`). A language
picker, a search box (`q`, over the key and every text), and filters by `unit` and `state`, over
`GET /admin/i18n/messages?locale=` paged by `page` and `pageSize`. Show `summary` at the head on
every page: "12 overrides; 1 outdated, 1 orphaned, 1 invalid", each count a link to `state=`. A row
shows the `en` base, the base in the language (or "falls back" when `base` is null), what readers
see (`effective`), and who last changed the override (`override.updatedBy`). The editor shows the
`placeholders` the text must keep, as chips the operator can insert, and saves with
`PUT /admin/i18n/messages/{locale}/{key}` `{message}`, redrawing the row from the answer; a 422
names the problem (`message_override.placeholders` lists both sets). "Use the system's" is
`DELETE` on the same path. Say on an `outdated` row that the base changed since the override was
written, on an `orphaned` row that it answers nowhere and can be removed, and on an `invalid` row
that readers are seeing the base until the placeholders are fixed. The record's history is the
usual history panel (`/admin/history/message_override/{locale}:{key}`), with restore. Say that a
saved sentence reaches every reader within two seconds. Journey:
[messages](../journeys/04-instance/messages.md).

## Phase 5: Content modelling

### `content-types`

**Nav** `content.types`. Types, reusable fields, field sets, order of fields, and a type's sale rules.
Everything later renders from this, so build the field editor with the same `form-kit`. An attached
field is edited in place with `PATCH …/fields/{fieldId}` (what is left out stays). A field in
use is deactivated, not deleted: `isActive: false` on a type, and there is no hard delete of a type.
Send the type's `version` with a change (409 `common.changed_since_read`). A choice field takes its
options from a list with `config.optionsFrom`: offer the sources of
`GET /admin/field-metadata/option-sources` ([form-kit](#form-kit)).

- A text or long-text field takes `config.pattern` (at most 200 characters; `^` and `$` ask for the
  whole value) and `config.checksum` (`luhn` or `mod11_descending`, offered as a choice). One that is
  not valid, or on another type, is 422 on its own setting: `content.field_pattern_invalid`,
  `content.field_checksum_invalid`.
- Saving the sale rules with a tax class that was deleted meanwhile is 422 on `tax_class`: read the options again.
- Sale rules have their own endpoint: a `config.sale` that differs from the stored one is 422
  `content.sale_rules_have_their_own_endpoint` (use `PUT /admin/content-types/{key}/sale-rules`, where
  `null` returns a rule to inheriting and a withheld panel is 403 `sale_rules.panel_forbidden`).
- A field reference that names nothing is 422 `content.field_reference_unknown`; detaching a field a
  computed input, inheritance, the breadcrumb or a reverse relation names is 409
  `content.field_referenced_by_type`; a type its layout templates use is 409 `content.type_in_use`
  (`templates`). A field answer carries `fieldSetKey`.
- What a list card shows is `config.card.fields`, at most 12 field keys in order: offer only the
  type's active fields holding text, a number, a choice, a date, a URL or a reference, with no read
  permission and no members-only gate. Anything else is 422 on `config.card.fields[n]`
  (`content.card_field_unknown`, `content.card_field_type_not_allowed`,
  `content.card_field_not_public`). The product type's cards carry them as `fields`.
- Where the type's entries live is `config.pathPattern`, a text box beside "routable": a path that
  starts with `/` and ends with `/{slug}`, which may also name `{key}` (the type's key), e.g.
  `/collections/{slug}`. Empty keeps `/{slug}`. The canonical, the sitemap and the path lookup follow
  it at once. When it differs from what was read, show a ticked box beside it, "Keep the old addresses
  working", and send `redirectOldAddresses: false` when it is unticked: one redirect rule for the whole
  pattern is written otherwise (#304), listed under `links`. A bad pattern is 422 on `config.pathPattern` (`config.path_pattern_not_a_pattern`,
  `config.path_pattern_unknown_placeholder`, `config.path_pattern_slug_last`), and so is a pattern on
  a type whose URLs compose from its hierarchy (`config.path_pattern_with_composed_urls`): disable the
  box while `hierarchy.composedUrls` is ticked. Switching `hierarchy.composedUrls` **on** moves every address of the
  type too and reads the same `redirectOldAddresses`, so show the same ticked box beside that switch when it is turned on.
  Switching it **off** writes no rule, on purpose: an address made from the tree (`/parent/child`) is not one pattern
  that a rule could cover. Show no box then, and warn before the save: "The addresses made from the tree stop
  working, and nothing sends visitors on from them."

The sale rules tab is read-only for an operator whose view has no panels: their save is 403 (#181), so hide the tab or
its Save button when `panels` is empty.

The shipping panel has a choice, `shipping_free_threshold_basis`: whether a method's "free over X"
is reached by the basket before its discount codes (`before_discount`, the default and what every
shop did) or after them (`after_discount`). The storefront's quote and the checkout both read it.

### `taxonomies`

**Nav** `content.taxonomy`. Trees of terms, drag to reorder, translation per language. `hierarchical` filters
the list to trees or flat vocabularies. Any picker of a term uses `GET /admin/terms/` (`q`, `ids`,
`isActive=true`) and shows each term's vocabulary. A vocabulary in use
is 409 `taxonomy.in_use` with the counts of fields and entries. A vocabulary's "Term page address"
(`pathPattern`, e.g. `/brand/{slug}`) overrides the instance's `term_path_pattern` for its terms; empty
sends `null`, and a pattern the setting would refuse is a 422 on the field with its key. A
changed one has the same ticked box as a content type's, "Keep the old addresses working"
(`redirectOldAddresses`, #304). The `term_path_pattern` setting has no box: changing it writes one rule for
every vocabulary that keeps it, and says so in its label. Vocabularies, spec forms, layout
templates, sale rules and form questions are the instance's: writing them from one organisation is 403
with the area's `…_are_the_instances` key.

### `spec-forms`

**Nav** `content.specs`. Specification sheets: groups, keys, translations. The read carries `translations`
on the form, each group and key, and `optionLabels` per key: fill the translation tabs from it. A GROUP
key needs a member (400 `spec.group_requires_subfield`); a key takes `fieldSetKey`.

### `layout-templates`

**Nav** `content.layout_templates`. Reusable page layouts, filtered by origin (`isSeeded`) and by "any type"
(`forAnyType`), each with `contentTypeName`; `capture` makes one from an entry. A taken key is
409 `layout.template_key_taken`, a template for a type with layouts off 422 `layout.not_enabled`.

## Phase 6: People

### `people`

**Nav** `people.people`. The people of the acting organisation: a list with search (`q`), sorted by name or by last relation, and a
page per person. There is nothing to edit.

- **Which page a person opens.** Ask the menu: with `people.users` in it, a person in an order, a ticket, a form, an audit row
  or a comment opens `/admin/users/{id}`; without it, `/admin/people/{id}`. Never lead an operator to the first without that key: it is 403
  `user.instance_only`. A search hit's `adminPath` already leads to the right one. An operator with neither key gets plain text.
- `email` and `phone` are what this organisation's own records hold, and are null where none holds one: say "no address here", not
  "no address". They may differ from the account's, which is never answered here.
- `relations` says how each is related, by key, with the first and last time. Words for a key are the panel's; show the key where you have none.
- A person without a name reads "Unnamed account" and a short reference wherever an answer carries `displayName` to an organisation's
  operator: it is not an id and opens nothing. `/admin/people` answers `firstName` and `lastName` null instead: write "Unnamed account" yourself.
- **As a file:** offer "Export" where `GET /admin/exports/` lists `people.of_organization`: `POST /admin/exports/` with the search as
  `filters: {q}`, or a view's `savedViewId`. Names, emails and phones are its personal columns, with the reason they ask for.
- **Views:** `resource: "people"` in saved views, with `q` and the sort.
- **Not yet for one organisation:** bringing people in from a file
  (quarkinocom/quarkino-core#296), and writing to them together.

### `users`

**Nav** `people.users`, there only for an operator who speaks for the instance; everything here is 403 `user.instance_only` to anyone else, and
[`people`](#people) is their page. List with search, filters (`group`: a customer group's id) and export; a page per person with roles, sessions, activity,
addresses, orders by way of the orders list, wallet and groups. Deactivate, merge (`absorb`: cannot
be undone), change email, impersonate. Deletion erases personal data: ask twice.
Deactivating, erasing and demoting are 409 `organization.would_leave_no_administrator` while the account is an
organisation's last undated administrator (#301). List `details.organizations` with the two ways on: another
administrator there, or, where there is nobody else, archive the organisation.
Deactivating takes the person's comments and reviews off the storefront, out of every count and average,
until they are reactivated (#251): say so in the confirmation. Privacy
requests (exports, postponed erasures, due and overdue) are in `GET /admin/privacy/requests`, read only,
experimental. Outside identities are in the user's detail; an operator unlinks one and can never link one.

- **Remove a lost second step**: `DELETE /admin/users/{id}/second-factor` takes the authenticator, every
  passkey and every recovery code. It needs `second_factor_reset:manage` and a fresh step-up; the
  caller's own account, an operator acting for one organisation and a person of equal or higher rank are 403. The person is told by email. `changed: false` means there was nothing to remove.
- **Before a merge**, send it with `dryRun: true` (the same permission and step-up): `moved` and `steps` say how many rows
  of each kind would change hands, and a refusal is the one the merge would meet. Show it, then ask.
- A row's `summaries["commerce.orders"].count` and a person's `summaries` (orders, what they spent, what their
  wallets hold) are there only for an operator who may read those pages, and only for a module that is on:
  draw what is there. Money is a row per currency; never add two.
- An absorbed account answers 410 `user.merged` with `error.details.mergedIntoId`: open the survivor.
- Impersonating a disabled account is 409 `impersonation.subject_disabled`.
- `GET /admin/users/export` takes every filter the list takes, `label` and the date ranges included:
  pass the grid's filters. 503 `transfer.download_not_recorded`, here and on the newsletter's, a form's and a
  report's file: it could not be recorded who took it, so no file came. Say so, and "Try again".
- Changing a person's phone does not change it (#252): the new number waits for the code sent to it,
  which the person enters signed in. Show `pendingPhone` (the number and when it lapses) beside the
  phone, and say in the save's confirmation that the person must enter the code. The email and the old
  number are told at once. 422 `account.phone_verification_unavailable` means no gateway reaches the
  number. Clearing the phone is written at once. 429 past six changes of one account's number in an hour.
- **Put a number in force for a lost phone**: `POST /admin/users/{id}/phone-override` with `phone` and
  a `reason` (ask how the caller was verified). It needs `phone_override:manage` and a fresh step-up;
  the caller's own account, an operator acting for one organisation and a person of equal or higher
  rank are 403. The number is in force at once but unverified: it counts for no step-up until a code
  sent to it signs the person in. It ends every session and trusted device on the account: say so in
  the confirmation. The person is told at their email and at the number they lost. The reason is kept
  in the audit log; the person's activity feed lists the change and who made it.
- A unique profile field holding somebody else's value is 409 `profile_field.value_taken`; a language
  the instance has not enabled is 422 `locale.not_enabled`.

### `customer-groups`

**Nav** `commerce.customer_groups`. Groups, price lists, and a customer's groups and memberships.
A group (with `memberCount`) and a price list are each read by id (experimental). Deleting a price list
that holds prices is 409 `price_list.has_prices` with the count: confirm, then send `?force=true`, which
deletes the prices too. A group a membership plan gives is 409 `customer_group.in_use` (counting
`plans`). Who is in a group is for an operator who speaks for the instance (403 `user.instance_only`).
A person's page shows `effective`, the group in force: with `implicit: true` it is the shop's
default and they are in no group. A taken key is 409 marked at `key`. Use of a member's allowance outside
the product is recorded with
`POST …/memberships/{subscriptionId}/usage` (`amount`, a reason, an `idempotencyKey`; 409 when less is
left or the plan has none), experimental.

## Phase 7: Content

### `entries`

**Nav** `content.entries`. The largest screen; build it in this order:

1. list per type with `GET /admin/entries/filters` driving the filters; the search box (`q`) looks in every
   language, and in one when the language filter is set; `schedule=publish` keeps those with a
   date to go live and `schedule=unpublish` those with a date to be taken down, whatever their status;
   show `path` under the title (null: it has no page; on a draft, "will be at"), and draw the tree from `parentId`;
2. create and edit, rendered from field metadata, with `data` errors per field (422);
3. publish, unpublish, schedule, duplicate, restore, pin (offer "unpin" when `pinnedAt` is set), parent;
4. terms, specs, prices; for a type with no taxonomy field, `GET …/terms` is what `PUT …/terms` replaces: with
   `hasWithheld` true, warn that a save removes terms the operator cannot see;
5. blocks, rows and layout;
6. versions with rollback, incoming references before a delete, a preview token;
7. translations: link, coverage, machine translate. `force` or `staleOnly` over a **published** version
   takes it off the site and needs `content.*.publish` (403 `translation_job.published_needs_publish`,
   #258): say so before the press.

`effective` shows the inherited result. Pricing and specs appear only where the type has them, and specs
only where the `specs` feature is on (404 otherwise). Send the entry's `version`, and the sheet's for
specs ([foundation.md](foundation.md#writing)). Refusals worth a sentence: a language the instance has
not enabled (422 `locale.not_enabled`), scheduling a published entry (409
`entry.schedule_already_published`), a restore whose shared-field code another product now holds (409
`entry.shared_field_value_taken`), and a retired tax class on a product that does not have it (422 on
`tax_class`, [tax](#tax)). The list filters by `?label=` and `?isTemplate=`.

### `media`

**Nav** `content.media`. Library with upload ([foundation.md](foundation.md#files)), focal point, video
poster, usages (show them before a delete), orphans. Build the picker as a component: many screens use
it. A public file can be shown from the panel's own origin (#192). Its record may have lost its file: the
address is then 404, so give every image a fallback. Alt text, title and caption (a map per locale) and the folder are edited with `PATCH /admin/media/{id}`;
the library is searched with `q`, `folder`, `unfiled` and `mimeFamily`, its "missing alt text" tab is
`missingAltText=true`, and `GET /admin/media/folders`
feeds a folder picker. Experimental. On a file whose `scan.status` is `FAILED` or `SKIPPED`, "Check again" (`media.edit`) →
`POST /admin/media/{id}/rescan` → 202, `PENDING`: say first that the file is served to nobody until the
verdict. 409 `media.scanning_off` while `media_scan_enabled` is off: offer no button while `scanningEnabled` of `GET /admin/media/` is false. Every asset carries `isPrivate`; a private one answers `url` null,
and so do each size and the video's cover (#178). Branch on `isPrivate`, never build an `<img>` from a
private asset, and draw an icon by kind in the library and the picker. A private file has no public address: to open one, `POST /admin/media/{id}/private-link`
(`private_links.create`, from the capability `media:private_link`, plus the permission of the file's
content), with an optional `variant` (`original` by default, or one of the file's renditions), answers
201 `{ url, expiresAt, expiresInSeconds, variant }`, good for a few minutes (the setting
`media_private_link_ttl_seconds`, 120 by default). Open `url` (a path on the API: see [the desk's files](#helpdesk-desk)) in a new tab without the session cookie (a refusal is a page there, in the browser's language, with "Try again" where it helps, so the panel needs no dialog of its own),
or copy it with its countdown. No link is made for a file still being checked, or one that did not pass (the two 409s below): read `scan.status` of the asset first (`CLEAN` and `SKIPPED` are served) and say which it is (#349). A link made before the file was withheld answers 404 when opened. A file the operator may not open is 404. A
public file is 409 `media.private_link_public_file` (use its URL); a case document
(`media.private_link_case_document`), a submission's file and a payment receipt
(`media.private_link_opened_elsewhere`) are 409 and open from their own record. A file still being checked
is 409 `media.private_link_being_checked` (offer "Try again"), one that did not pass
`media.private_link_withheld`. Setting a focal point while the asset
moves between locations can be 409 `media.asset_moving`: try again. A variant that is not WebP carries
its `format`.

### `menus`

**Nav** `content.menus`. A tree of items, drag to reorder. The list's tabs are `?isActive=true` and `false`.

### `collections`

**Nav** `content.collections`. Hand-ordered sets of entries, terms and people. An item's `name` is null when
the member is gone or is not this operator's to read: show its type and id then. `visible: false` marks a
member a guest does not see on the shelf: a draft, one for members or a role, or one still in early access
(#336). Say "not shown to everybody", not "unpublished".

### `translation`

**Nav** `content.translation`. Ask `GET /admin/i18n/translatable` first: it lists the kinds this operator may
translate, so no column answers 403, and in `locales` the languages that are on (`GET /admin/i18n/locales` is the developer's). Coverage names each missing record (`missing[].name`). Coverage, translate a record, bulk with an **estimate first** (it costs money), review queue, glossary
with import, memory. Partly experimental. The estimate carries `calls`, the vendor calls the run needs;
a run over the hour's allowance is 422 `automation.run_exceeds_hourly_limit` (`details.needed`,
`details.remaining`), and with automation off a start is 400 `automation.disabled`. In the review queue,
send the draft's `version` with an approval (409 `common.changed_since_read` when it was rewritten) and
offer a `reason` with a rejection (shown as `rejectionReason`). A glossary target's language must be
enabled (422 `glossary.target_locale_not_enabled`). Which languages exist is the [`languages`](#languages)
screen, and the system's own sentences are the [`messages`](#messages) screen.

## Phase 8: Commerce

### `orders`

**Nav** `commerce.orders`. List, order page (status, payments, refund, handover, reopen, payment
links), then the **desk**: a draft built step by step, every write with `If-Match`. Ask
`edit-policy` what may change and show its reason. **Invoices and credit notes** are listed across
orders with `GET /admin/fiscal-documents/` (kind, order, issue date, number), opened with
`GET /admin/fiscal-documents/{id}` and downloaded with `.../pdf` (200 with the file, or 202 and the
state to ask again on; there is no URL to the file). `POST .../render` retries a page that failed.
They are guarded by the orders' own permissions. Experimental.

Each order line has `lineTotalCents`: the agreed price where there is one, else the unit price,
times the quantity, and `netCents` and `taxCents` (null where never worked out). The `Order` component
also declares `statusCategory`, `statusLabel`, `lastPayment` and, on a line, `variant`, `slug` and
`image`, as optional: the customer's reads fill them and the admin's do not, so the panel does not rely
on them.

**The place's names.** Beside the stored `city` and `province` (text, often the place's base name or a province's
code), every address has `cityName` and `provinceName` in the operator's language: show them, and the text where
they are null. The desk's lookup, the deliveries and a person's addresses have `divisionId` too: send it with a
draft's address. The two names may be sent back and are not read.

**The map pin and the second phone (#66).** An address, on the order (`shipTo`), in the desk's lookup and in
a person's book (`people`), may have `latitude` and `longitude`, both or neither, and `secondPhone`, often a
landline. Show the pin on a map or as a link, and copy all three when an address is picked for a draft: both
address writes replace the whole address, so what is not sent back is gone. Half a pin is 422
`address.location_incomplete` by the missing half.

**When it is due (#348).** The list, the order page and every draft answer fill `deliverySlot` (the booked
day and hours, null without a seat; a draft's is the one chosen, not yet booked, #358) and `couponCodes` (every code; `couponCode` is the first). A draft
also has what was chosen, to redraw the form: `shippingMethodId`, `shippingMethodKey`, `deliverySlotId`,
`deliveryDate`; a storefront order has its method as a title and courier only. `deliveryFormAnswers` is on
the page and the draft, not the list. `GET /admin/orders/deliveries?from=&to=` (at most 92 days,
`methodId`) is the day's round, each with `recipient`, `phone`, `city`, `address`, and for the courier `secondPhone`, `latitude` and `longitude` (#66), and its place (`divisionId`, `cityName`, `provinceName`) (null on an order with no address). **An invoiced order takes no edit of its amount** (409 `order_desk.edit_invoiced`): as shipped that is every paid order; read `amountChangesRefusedBecause` of `GET /admin/orders/{id}/edit-policy` before offering one. **An edit moves what is paid (#79):** read `paymentStatus` and `settlement` again after adding or removing a line or releasing a code. A paid order can become `PARTIALLY_PAID` in the state it is in: show the balance (`totalCents` less `walletAppliedCents` and `paidCents`), and offer both "Record a payment" and "Send a payment link" for it, in every state that has not ended, unless it is closed or a draft. The customer can also pay it from their own order. An unpaid one can become `PAID` and move on. **Money to give back by hand:** the page's `moneyByHand.dueCents`; show it
until it is 0, and prefill the return with it.

- **Whom an order is for.** `email` may be null: then `phone` (E.164) is there, and at least one of the
  two always is (#68). Show whichever there is, in the list, the page, a claim, an invoice's buyer and the
  recent orders of the dashboard; offer "email the customer" only where `email` is set. The list's search
  finds an order by that phone. Send a phone as the operator typed it, here and in every other search (people,
  users, the desk's customers, the search box, the helpdesk): the core reads `0912…` and Persian digits. `checkout_guest_contact` (settings, commerce) says what a guest is asked for.
- **The order page.** `availableMoves` (`status`, `localizedLabel` for the button, `label`, `labelKey`, `key`) are the moves the reader may make
  from the order's state: render the move buttons from it, none on a closed order. `payment` is the
  paid attempt, else the latest. `customerUserId` (null for a guest) links the customer, and
  `agreedTerms` (`key`, `version`, `versionId`, or null) opens the terms it was placed under
  ([documents](#documents)). An order finalised at the desk has no `agreedTerms`: show `consentDocVersion` and
  `consentChannel` (what the operator gave), `consentAcceptedAt` and `consentRecordedByUserId`. `refundedCents` can pass `totalCents`: a refund gives back the whole charge, an overpayment left by an edit
  included (#79). `refundSupported: false` means the gateway cannot give the money back:
  offer no gateway refund, but "Record a return".
  An order paid again after an edit has two payments at the gateway, and a refund makes one entry in `refunds` for each. Where
  the second is refused, the request fails and the first stays: read the order again, show what went back
  (`refundedCents`, and the event `partially_refunded`), and let the operator press again for the rest.
- **The history.** Each of `events` is `{ type, message, note, createdAt }`. `message` is in the
  reader's language, made when it is read (#312); an event stored before keeps its English sentence.
  `note` is what an operator typed on the move, for colleagues: show it apart from the message, as
  the team's. The customer never sees it. The same text and note are in the timeline's payload.
- **Moves.** Send `expectedState` with `PATCH …/status`: an order no longer in it is 409
  `common.changed_since_read` and nothing is written. A cancel or a refund answers the same when a balance is
  paid at that moment (#79): the money sent back before it stays counted; read again and press again. Cancelling a placed order needs a `reason` (422
  `order.cancel_reason_required`): the operators' note, which the customer never sees. Offer
  `cancellationReasonKey` beside it, one of `customer_request`, `out_of_stock`,
  `payment_not_received`, `superseded`, `shop_decision`: that ready reason, translated, is what the
  customer reads (`shop_decision` when none is chosen). The list is a fixed catalogue in code, not
  the shop's to extend: a cause that fits none of them is `shop_decision`, and the detail goes in the
  note. Two closes at once: the second is 409 `order_close.already_closed`.
- **Money given back by hand.** Cash, a transfer, and a payment at a gateway with no refund (every redirect gateway,
  `refundSupported: false`; #79): `moneyByHand.heldCents`. The shop sends it back and records it here, with the
  transfer's reference in `bankRef`. Such an order that is cancelled stays `PAID` with a `refund_due`
  event until the return is recorded: `POST /admin/orders/{id}/payments/returns`
  (`order_desk.payments.create`), which sends nothing and refuses more than is held (422 `order_payment.return_exceeds_held`). Until then
  `POST …/refund` is 422 `order.refund_return_by_hand_first`, with the amount: offer the return instead. The last of it moves a paid
  order to refunded by itself; an accepted return's part is due the same way. Send an `idempotencyKey` per form: without one a second
  press records a second return.
- **Money above the total.** `settlement` on the order's read, as on every edit's answer: `owedCents`, `refundableCents`, and
  its two parts. `handReturnableCents` above 0: offer "Record a return" with that amount (`…/payments/returns`, above); the order
  stays paid. `gatewayRefundableCents` above 0: offer "Give back" with that amount:
  `POST /admin/orders/{id}/payments/excess-refund` (`orders.process`, no body, an `Idempotency-Key`) gives it back
  and the order stays paid. 409 `order_payment.no_excess_held`: read the order again. The event `paid_above_total` says a payment
  arrived for more than the order cost by then.
- **A gateway that does not give back.** 502 from a refund, an excess refund or a cancel: `order_payment.refund_refused` (nothing
  went back), `order_payment.refund_refused_in_part` (some did: read the order again) or `order_payment.refund_unanswered`
  (nobody knows: do not offer the button again; the next press is 409 `refund_resolution.attempt_unanswered` until it is decided).
- **Payments at the desk.** An order with nothing owed is 409 `checkout.order_not_payable`; more than the
  balance is 422 `order_desk.payment_exceeds_owed`. A draft, an ended or a closed order takes no money
  (409 `order_payment.order_draft`, `…order_ended`, `…order_closed`); `effectiveAt` in the future or past
  `order_backdate_max_days` is 422. A payment without `idempotencyKey` is a new one while something is owed: send a key
  per attempt; a key of another order is 409 `order_payment.key_reused`. When recording failed after
  the money was written (the order shows it as received and is not paid), send the same amount and method again. A payment link for a draft is
  409 `order_payment.order_draft`.
- **What came back.** `refunds` on the order page's read, oldest first, `[]` when there is none; the list of orders
  has none. Draw amount, date, `method.label` (or the wallet) and `status`: these are what the customer reads, the
  same. Then what only the shop knows: how it is known (`source`: `GATEWAY`, `NONE`, `NOTICE` made at the gateway's
  own site, `OPERATOR` decided by a person, `BY_HAND`), the gateway's `reference` to copy, and who
  (`recordedByActorId`, `resolvedByActorId`). A `failed` one shows `failureReason`, and says that the customer is not
  shown it. `outcome: ERROR` is unanswered: link it to its decision by `id` ([transactions](#transactions)). A return
  by hand links to its payment by `transactionId`.
- **A line put on a placed order.** Its price is the catalogue's. Another price takes
  `order_desk.discounts.create`, else 403 `order_desk.pricing_not_permitted` (#348): without that right show the
  price as text and not as a field.
- **A payment link.** `link.url` is the address to send, made from the organisation's `payment_link_path`
  (settings, a path with `{token}` once) under `storefront_url`; null while the path is empty: say where to set it,
  and offer no copy button. An order paid, or with nothing left to pay, is 409 `checkout.order_not_payable`, an
  ended one 409 `order_payment.order_ended` (#348): offer no link there.
- **A selection of orders** is never refunded together: neither a refunded nor a cancelled state is among the bulk move's values, and
  an order whose move would give money back fails alone with `order.refund_one_at_a_time` (#348). Link to its page.
- **Refunds.** While a refund attempt is left unanswered, a move that refunds is 409
  `refund_resolution.attempt_unanswered`: link to the attempt ([transactions](#transactions)) to resolve
  it. While one may still be answered (15 minutes from its claim) it is 409
  `refund_resolution.attempt_in_flight`, from the refund and from deciding it: say "wait", offer no decision.
- **Lines.** Show `lineTotalCents` in the total column, on an order and on a draft: a line with an agreed price is not
  `unitPriceCents` times `quantity`. A line with `origin: "gift_packaging"` is the wrapping the
  customer chose, by its name (`title`) and key (`reference`); at 0 it is a free one, still to be wrapped.
- **A new customer at the desk.** Ask for what `requiredIdentifiers` of the public auth settings names: an email, a
  phone or both. 409 `order_desk.customer_exists` or `order_desk.phone_customer_exists` is somebody to search for;
  `…address_has_account` and `…phone_has_account` (an operator of one organisation) mean: make the draft out to the
  address or the number, with no `userId`. A customer with a phone alone needs that `phone` on the draft too.
- **The desk.** A draft for a customer with an email or a confirmed phone needs neither typed; else send
  `email` or `phone` (400 `order_desk.email_required`). A draft records who opened it: `?status=draft&createdBy=<me>` lists "my open drafts".
  Its `problems` (`key`, `fields`, `message`) say why it could not be priced again; the draft is still
  answered 200 so that shipping can be changed: show them above the totals. Every draft answer carries
  `couponsDropped`, the codes the change took off: say which. A status move on a draft is 409
  `order_desk.finalise_required`: finalise it instead. The placed order's line and
  address routes refuse a draft (409 `order_desk.edit_draft`): edit a draft with the draft routes. A
  stale `If-Match` is 409 `order_desk.version_stale`. Fill the courier picker from
  `GET /admin/orders/drafts/{id}/shipping-options` (experimental), asked again after the address or a line changes, and
  send the option's `methodId` and `methodKey`: any other method is refused. Finalising, and adding a
  line to a placed order, are 409 `order_desk.piece_taken` when somebody else has the piece (the message
  names it; nothing was written), and finalising a draft whose time is over is 409 `order_desk.draft_expired`.
- **Retries.** Opening a draft, adding a line or a free line, setting a line's price, adding a line to
  a placed order, a refund and a status move take an optional `Idempotency-Key`: send one per attempt
  and repeat with it after a timeout (`Idempotent-Replayed: true` on the replay).

### `transactions`

An operator acting in one organisation is given its payments and their counts (#222): draw no organisation column
for them. For whoever speaks for the instance a row's `organizationId` says whose it is, null for a wallet's top-up;
a column there tells the desks apart.

**Nav** `commerce.payment_transactions`, `commerce.refund_attempts`. Offline payments with a receipt to confirm or reject; refund attempts to resolve by hand (the unanswered, and by default a `PENDING` older than 15 minutes).
The list filters by `orderId` (one order's payments, for the order page) and `relatedId` with `kind`
(one payable's). Confirming an outgoing attempt is 409 `payment.outgoing_not_confirmable`, and an open online one its gateway has not
confirmed is 409 `payment.gateway_not_confirmed`: offer Confirm for a receipt (`CLAIMED`, or an offline method's `PENDING`) and
for a row flagged `payments.amount_mismatch` or `payments.apply_refused` that is still open. A rejection's
reason is in `reason`; `bankRef` is what the payer gave. Every read of a receipt is audited (`payment_receipt.opened`); when that cannot be written, 503 `payments.receipt_not_recorded` and no file: offer "Try again". An attempt a reused
gateway receipt tried to confirm carries `opsFlag: "payments.charge_reused"`: show `opsFlag` for review.
A row's `reason` is shown as `GET /admin/payments/transactions` gives it: an operator's own words, or, for a gateway attempt the scheduled re-check closed (#174), a sentence already in the operator's language. A filter on `opsFlag=payments.recheck_unresolved` is the list to work: attempts the bank never answered for, for which offer both buttons though they are `FAILED`: Confirm asks the gateway once more (200 paid; 409 `payment.gateway_not_confirmed`, it said no and the row leaves the list; 502 `payment_gateway.gateway_unavailable`, still silent; 409 `payment.not_confirmable`, nothing to ask with), and Reject, once it was looked up in the gateway's panel, takes the mark off. `payments.disputed` is a card payment its payer disputes, to answer at the gateway, and `payments.dispute_lost` one the payer's bank took back.

### `reservations`

**Nav** `commerce.reservations`. Extend, release, convert to a draft order (the draft's version in `If-Match`;
missing is 422 `order_desk.version_required`). Extend and convert take an optional `Idempotency-Key`. A
hold carries its `quantity`, `heldSince` and `extensionCount`, and its `holder` a `name` and a `phone` where they are
known (none for a guest's basket). Extending a released hold is 409 `order_desk.hold_not_active`, and a
finalised order's hold 409 `order_desk.hold_ends_with_order`; a draft's own expiry moves with its hold.
Converting a hold a draft or an order keeps is 409 `order_desk.hold_belongs_to_order`: offer convert only for a
basket's hold, and show the message, which names the piece and the order. `holder.kind` is `order` for a placed,
unpaid order's hold (#348): it is listed under `active`, never `expiring`, and its `remainingSeconds` is null, as it
ends with the order. Draw no countdown, and link the order.

### `claims`

**Nav** `commerce.claims`. Returns: list, inspect, decide, transition. An operator opens one for a customer, and
the reasons are edited. Gap D6, what is left: the flow's states and moves are the code's, with no
route to read or edit them; a claim says only its `stateKey` and `stateName`, so the panel cannot list the
moves a claim may make. A claim carries `currency`, `customerUserId` (null for a guest) and the `customer` (`name`, `email`, `phone`): show the name, else the email, else the phone. `GET /admin/claims/{id}`
also has `refundIfAccepted`: show it beside the decision (pieces, delivery, payment, store credit); it is null once the
claim is over, when `refundedMinor` says what moved. A move to `rejected` needs a reason, the move's `note` or a rejected item's (422
`claim.move_rejection_reason_required`): ask for it in the dialog. Decide and transition take an
optional `Idempotency-Key`; every move is audited (`claim.moved`). Opening a claim counts quantities:
more than is left on a line is 409 `claim.quantity_exceeds_unclaimed` (`item`, `remaining`), an unpaid
order 409 `claim.order_not_paid`, an ended one 409 `claim.not_eligible`. A finalisation whose refund is
still at the gateway is 409 `refund_resolution.attempt_in_flight`.

### `inventory`

**Nav** `commerce.inventory`. Per product: units, movements, thresholds, reasons; find an item by serial. Retire rather than delete.
Beside a unit's thresholds, "at most per order" (`maxPerOrder`, 1–999, empty for none) on the same
`PATCH …/units/{id}/thresholds`; each unit row reads it back.
Stock across every product. Counting it is [`stocktakes`](#stocktakes). `?locationId=` on the stock list
leaves what one location holds, with `quantityAtLocation`: show it beside the total (#358).

- **Show a reason by `label` and edit it by `name`** (#212): `label` is the shipped name in the reader's language, or
  the operator's own word (`labelKey` null); a form that puts `label` into `name` stores a translation. The
  kinds' `label` and `meaning` are in the reader's language too: the name of the kind, and its help text.
- **A unit's ledger**: `GET /admin/inventory/units/{id}/movements` (experimental), newest first, each
  with reason, place (`location`), who recorded it (null for the system) and the document; `balance` is the total whatever
  the filter.
- **Stock locations** (experimental, `inventory.config`): the list with `?includeRetired=true`, retired ones
  greyed. Add with a key and a name (`POST /admin/inventory/locations`; the key is chosen once: say so),
  rename, retire and bring back (`PATCH …/locations/{id}`). Retiring is 409 for the default one (offer no
  button), one that holds stock (`inventory.location_holds_stock`, `details.units`: link to the stock
  list with its `locationId` and `includeRetired=true`: what holds it there may be a retired unit) and one being counted.
- **Move stock between locations**: a form with unit, from, to and quantity, the locations from
  `GET /admin/inventory/locations` (experimental, the default first), narrowed to the unit's `organizationId`.
  With only the default there, offer "Add a location" instead.
  `GET /admin/inventory/units/{id}/locations` (experimental) says what each of them holds of the unit: show it beside
  the source, and offer no more. `POST /admin/inventory/transfers`
  (`inventory.config`) writes the movement out and the movement in at once (reason `transfer`); the
  unit's total does not change. More than the source holds is 422 `inventory.stock_below_zero`, the same
  location twice 422. Send an `Idempotency-Key`.
- The reason `transfer`, and `stocktake`, `opening_balance`, `reconciliation` and `cost_correction`, are
  written by documents: leave them out of the hand-written movement's picker (422
  `inventory.reason_written_by_documents` on `reasonKey`).
- **Recording stock by hand** (`POST …/units/{id}/movements`): with more than one location, ask which
  (`stockLocationId`, the default one preselected, what each holds from `GET …/units/{id}/locations`). Taking out
  more than that place holds is 422 `inventory.location_holds_less` on `stockLocationId`.
- **A piece by serial** shows `acquisitionCostMinor`, in `acquisitionCurrencyCode` (null: the instance's own), only with `inventory_cost.view`; a serial held in
  several organisations is 409 `inventory.serial_in_several_organizations` (act in one).
- **A piece's warranty**: `GET /admin/inventory/items/{serial}/warranty`, 404
  `inventory.warranty_not_found` when none is registered.

### `stocktakes`

**Nav** `commerce.stocktakes` (`/commerce/stocktakes`). Counts of the stock: open, count, close, abandon. An item of its own,
right after the inventory, for everybody who holds `stocktake.list`: whoever only signs counts off
(`stocktake_review:manage`) reads the list and one count and closes it, and reads nothing else of the
stock. So this screen asks for nothing under `inventory.view`, and links to a unit or a location only
where the operator holds that. Offer "New" where the item is `creatable`. The inventory screen links here.

- With more than one location, ask which is counted (`stockLocationId`, the default one
  preselected) and name it on the count's page and list (`location`; null on a count opened before 1.0.0-rc.5,
  which is of every place, #358). A unit on another open count of the same location is 409 `inventory.stocktake_unit_already_counted`:
  link to the count in `details.stocktake` (`id`, `note`, `openedBy`, `location`); units
  that cannot be counted are 422 `inventory.stocktake_units_not_countable` (`details.productUnitIds`); a batch
  with counts of units not on this count is 422 `inventory.stocktake_line_not_in_count`, all of them in
  `details.lines`, and none of it is kept (#267). A
  count may carry `countedAt`. A completion below zero names every line in `details.lines`.

### `coupons`

**Nav** `commerce.coupons`. Coupons, and rulebooks with preview and publish. **Build the rule editor from
`GET /admin/coupons/rule-types`**: each type's `labelKey`, `descriptionKey`, `kind` (gate or effect),
`legacy` flag and `settings` (`name`, `kind`, `required`, `min`/`max`, `options`, `unit` such as `minor`
or `percent`, `currency`, `refersTo`, `labelKey`), a module's types included. Amounts are minor units of the order's currency; a
scope rule holds entry ids (a brand is its entry's id); a customer allow-list holds user ids, shown as
names with `GET /admin/users?ids=`. Offer no new rule of a `legacy` type; a stored one sent back
unchanged is kept. `atLeastOneOf` (on a type, or on a list of rows) and `increasing` say what the settings
owe each other. A refused rule is marked at its setting from `details.fieldKeys`
(`rules[0].config.maxTotal`, `draftRules[…]` on publish). A rulebook says `hasUnpublishedChanges` and names
its publisher in `publishedVersion.publishedBy`; its codes are `GET /admin/coupons/?rulebookId=`.
A preview that is refused says why in `reason`, a sentence: show it as it is.

### `campaigns`

**Nav** `commerce.campaigns`. Timed price changes. One campaign is read by id (experimental). A per-cent
campaign naming an unknown currency is 422 `campaign.currency_unknown` on `currencyCode`. Beside `stackable`, say that campaigns that stack
together take off at most the type's `campaigns_max_discount_percent` (#268).

### `membership-plans`

**Nav** `commerce.membership_plans`. Plans, categories, entitlements. A customer's memberships are on their page, granted and revoked there; every customer's are in
`GET /admin/memberships/` (plan, status, source, customer, `expiringBefore`, with `status=ACTIVE` for who is about
to lose one). Experimental. A membership carries `renewals` (each cycle with its attempts and invoice
number). Use of an allowance is recorded from the customer's page ([customer-groups](#customer-groups)).

### `wallets`

**Nav** `commerce.wallets`, `commerce.wallet_deposits`, `commerce.wallet_top_up_products`. Balance, ledger, status; adjusting a
balance is its own capability and is audited. Deposits (experimental) and top-up products. See
[wallet.md](../wallet.md). An adjustment takes an `Idempotency-Key` header or the body's
`idempotencyKey`; both, differing, are 422 `wallet.idempotency_key_mismatch`. Creating a wallet that
exists answers 200 with it (201 is a new one). `isDefault: true` takes the place of the owner's default in that
currency (#348): say so before it is sent. A code of another currency is 409 `wallet.code_taken_other_currency`. A customer's
wallets list is empty until one is made. A ledger entry about an order has `reference.label`, the
order's number, beside its `type` and `id`: show the number and link it to the order. An entry's `reason` is ready to
show: the system's own words come in the operator's language, a person's as they wrote them. Never match on its text; `kind` says what the entry is.
`GET /admin/wallets/` without `userId` browses every wallet, each
with its owner in `user`. `GET /admin/wallet/deposits/count` is the deposits' number for the list's filters
(experimental). A deposit's `reversedMinor` is what was taken back of it; `refundReportedAt` says when the refund of the whole payment was
acted on, on a `REVERSED` one too (#358), so read it with `status`: on one still `PAID` it means the
credit was spent before the refund, the wallet was frozen and `amountMinor` less `reversedMinor` is owed: show it before
offering to unfreeze. Freezing takes an optional `reason`; a wallet's `freeze` is `{ at, reason, by, depositId }`, `by` null for the
system's own, and null on a wallet frozen before it was kept. Every wallet and deposit page is for an operator who speaks for the instance (the root organisation, or a grant
with `:all_orgs`): anyone else is 403 `wallet.instance_only` and has no menu item. Offer a top-up product's `providerKey` from `receiptProviders` in the products list, with
`ready` false shown as "not connected".

## Phase 9: Engagement

### `submissions`

**Nav** `engagement.leads`. Read, status, reply, export. A FILE answer carries `file` (`assetId`,
`name`, `mimeType`, `sizeBytes`, `downloadUrl`, `scan`; null when the file is gone): when `scan.status` is
`CLEAN` or `SKIPPED` download it, and otherwise say which it is; the address is
`GET /admin/submissions/{id}/files/{assetId}` (`submissions.view`, an attachment, audited; 503 `form.submission_file_not_recorded` with "Try again" when the
audit row cannot be written), never by the
public media address, which answers 404 for a private file. `formSlug` of another organisation's form is
404 `form.form_not_found`. A lead whose sender gave only a phone has `contactEmail: null` and
`contactPhone` set, in the list (which now carries `contactPhone`) and the detail: show the phone where the
email would be, and a row with no name falls back to the phone. Its reply box is replaced by the phone:
`POST /admin/submissions/{id}/replies` answers 409 `form.reply_needs_an_email` and keeps nothing. In the
export its Email cell is empty. Where the form opens helpdesk tickets (`helpdesk_intake_forms`), a guest's
lead with only a phone opens **no ticket**: it stays here, in the forms inbox, and is answered from here by
phone. The screen should not offer a link to a ticket for it. A signed-in sender's lead opens one as usual.

### `forms`

**Nav** `engagement.forms`. Forms and reusable form fields. `GET /admin/forms/?slug=` finds the one a setting or a content type names by its slug. A form's own read says which content types open
their enquiries with it, and whether the helpdesk opens tickets from it (`usedBy`): show it before it is switched off, and say that a page of the
storefront is not in it. Before a question is changed or deleted, ask
`GET /admin/form-fields/{id}/forms` and list the forms that carry it (`status`, `required`, the real
`total`). A question a form has keeps its key (409 `form.field_key_in_use`): change its label instead. A
form with leads is not deleted (409 `form.form_has_submissions`). A trap field (`honeypotKey`) named after
a question is 422. Every form and question write is
audited.

### `newsletter`

**Nav** `engagement.newsletter`. Subscribers and export (`text/csv`, `newsletter.export`; `newsletter:view`
reads the list without it). One subscriber is read by id
(`GET /admin/newsletter/subscribers/{id}`, experimental, the list row's shape; the list is the
instance's: an operator of one organisation is 403 `newsletter.instance_only`, and has no menu item). On a subscriber who has not
left, "Unsubscribe" for somebody who asked (`newsletter.edit`): a dialog with a required reason →
`POST /admin/newsletter/subscribers/{id}/unsubscribe` (experimental), which answers the row. Say that it
cannot be undone here: only the person subscribes again. Offer no "subscribe" and no removal; whether
removing an address may drop the proof of its opt-out is not decided.

### `cases`

**Nav** `engagement.cases`, `engagement.case_documents`. Queue, assign, status, review of private
documents. A download goes through a short token: never a permanent link. The review queue is
`GET /admin/cases/documents` (experimental, `cases.list`, `?label=`), `status` `pending` by default,
`approved`, `rejected` or `any`. The download token needs `cases.edit`, the permission that reviews a
document; status moves and assignment stay `cases.process`. An assignee must hold it in the case's organisation, or for
every organisation: fill the picker from `GET /admin/cases/{id}/assignees`, which lists whoever the assignment accepts. An infected file is 404. A case carries
`ownerUserId` beside `ownerEmail`, and `form` (null, or `id`, `slug`, `title`): label the answers in `data` from it. A document's
download that cannot be audited is 503 `case.document_not_recorded` and no file; its token is spent, so "Try again" asks for a
new one.

### `helpdesk-desk`

**Nav** `engagement.helpdesk` (in `people` where engagement is not composed). Only where the
`helpdesk` module runs (experimental). An operator's queues (`/admin/helpdesk/conversations`,
`view=mine|unassigned|department|all`, with filters that only narrow) and their badges (`…/counts`,
each equal to the open total of its view); one conversation with its ticket, its chat session that
has not ended and the requester panel; its thread by `seq`, notes included (`afterSeq` to catch up,
`beforeSeq` to scroll back). Mark read with `POST …/receipts { readSeq }` as the thread is shown,
and post `POST …/presence { viewing | typing | left }` at most every 2 s while it is open (`left` on
closing it). While the operator types, post `POST …/typing { active: true, target: "reply" | "note" }`
at most every 2 s and `active: false` on stopping (#183 D7); `target` follows the composer in focus,
and a note's typing is never told to the requester. Subscribe to `helpdesk.deskLive:<id>` beside
`helpdesk.desk:<id>` for the focused conversation: `typing` (who, and into which composer; a
requester's has `userId: null`) and `viewers` (the whole set of who has it open, for the collision
warning; drop it 30 s after the last one, and lapse a typing not repeated within a few seconds).
Nothing of it is kept: a reconnect replays none, and the desk learns the set at the next post. What the caller may see is the helpdesk's own predicate: a conversation outside it is
the 404 of one that does not exist, so the panel shows "not found", never "no access".

**The requester panel** (#182 T1) shows what the conversation holds: the name, email, phone and
language the person gave this organisation when they wrote. A marketplace seller's operator sees
only that: a customer's account is the instance's, so a portal ticket shows the name it was opened
under and no email or phone, and the panel should not offer "email the customer" where `email` is
null. An operator of the instance (acting at the root, or holding `helpdesk:oversee@all_orgs`) also
sees the account fill an empty field, as a shop of one organisation always has. In the thread a
requester's message has `author: null`: show `requesterName` beside it. It is the panel's own `requester.name`, in the
list too; null means nobody the reader may know a name for ("Visitor"), and a null in a realtime
summary leaves the name the list gave.
Beside the name and email, show who vouches for them (`requester.identity`): "from their account",
"from the site" or "typed, not verified". `typed` beside a `userId` means a sign-in linked the chat
but the words are still what somebody typed: the panel must not present them as the account's, and
an operator should not hand out an account's order on their strength.

**A message's files.** Every message in the thread, the writes' answers and the `desk` topic's
`message` carry `attachments`: `{ id, name, size, mime, state }`, in the order they were sent. Show
each under its message by name and size. `pending` is a file the scan has not cleared yet: show it
greyed, "being checked", with no open action. An infected file is never listed. Opening one →
`GET …/conversations/{id}/attachments/{attachmentId}/link` → `{ url, expiresAt, expiresInSeconds,
variant }`: `url` is a path on the API (`/media/private/<token>`), as every private link's is, so put the
API's address before it where the panel is served from another. Open it at once, in a new tab, without a session. Never store it or put it in a page
others see: it is good for a few minutes and opens the file for whoever holds it. Ask for a
fresh link on every click. A note's files are the desk's alone and open the same way. A 404
`media.media_not_found` is a file that is not on this conversation, is not scanned yet, or was
found infected: say "This file can't be opened", and refresh the thread. A link opened after the
operator left the team or lost the conversation is a 404 `media.private_link_invalid`.

**A follow-up** (#340). A closed ticket takes no reply; its requester opens a new one from it. The detail's
`related` names both ways: over the ticket, "Follows #<number>" from `followUpOf`, and on the closed one
"Continued in #<number>" for each of `followUps`, each opening that conversation. Null or empty shows nothing:
there is none, or the operator may not see it.

**Attaching a file** (#329). An attach button in the composer, for a reply and for a note, wherever the
operator may write: each file at once → `POST …/conversations/{id}/attachments` (multipart `file`; JPEG,
PNG, WebP or PDF, 10 MB) → 201 `{ id, name, size, mime, state }`, shown as a chip the operator can take
off (nothing to call: one never sent is cleaned later). Sending names the ids in `attachmentIds`, in the
order shown, at most 5. A 422 `MEDIA_UNSUPPORTED` or `MEDIA_TOO_LARGE` belongs beside the file. A 422 `helpdesk.attachment_not_usable` on
`attachmentIds` means one was sent already or was found infected: say so, drop the chips and let them
attach again; the text is kept, nothing was sent. The composer's switch from reply to note keeps the
chips, so say which it is on the button: a reply's files are the requester's to open, a note's never.

The writes (#182 C5b):

- **Reply and note**: `POST …/messages { body, visibility, clientMessageId, basedOnSeq, setStatus?, attachmentIds? }`.
  Send the `seq` the operator last saw as `basedOnSeq`: a 409 `helpdesk.stale_reply` means the
  requester wrote meanwhile; show the new messages and offer "send anyway" (`force: true`). A new
  `clientMessageId` per composed message, kept across retries: a retry answers 200 with the same
  message. A note's own author may change it for ten minutes (`PATCH …/messages/{mid}`); a public
  reply never. `helpdesk:moderate` redacts (`…/redact { reason }`), which cannot be undone: confirm it,
  and say in the confirmation that the message's files go with its text (a photo of a card or of an
  identity document is the usual reason). The answer has no body and no files; a file link the
  panel still holds for it stops opening (404 `media.private_link_invalid`), so drop it.
- **Ownership**: `…/claim` (a 409 `helpdesk.already_claimed` means somebody was quicker: refresh the
  row; on a waiting chat it is the pickup, and a 409 `helpdesk.over_capacity` with
  `details: { load, capacity }` means the operator serves their chat limit: say "finish a chat
  first"), `…/release`, and `…/assign { assigneeId?, departmentId?, note }`; a move to another team
  needs a note. A release and an assignment answer the conversation, and `moved: null`; when the move
  took it out of the operator's sight (a team they are not on, without `helpdesk:oversee`) every part
  is null and `moved: { conversationId, assigneeId, departmentId, department: { id, name } }` says where it went (#333): say
  "Moved to <team>" by `moved.department.name`, drop the row and close the conversation, never an error. Fill the team picker from
  `GET /admin/helpdesk/departments` (the active teams, for whoever works a conversation) and the assignee picker from
  `GET /admin/helpdesk/operators?conversationId={id}`
  (with `departmentId` when the team changes, #183): for a lead (`helpdesk:assign`) whoever it lists,
  the assignment accepts, and anyone else is the 422 `helpdesk.assignee_not_eligible`, so offer
  exactly those rows. An agent without `helpdesk:assign` may only hand over the live chat they serve,
  and is held to the transfer's test there too (422 `helpdesk.transfer_target_unavailable` on
  `assigneeId` or `departmentId`): offer them the transfer, not this.
- **Fields**: `PATCH /conversations/{id} { tags }` and `PATCH /tickets/{conversationId} { status,
priority, subject }`, each with `If-Match` (the conversation's `version`, the ticket's
  `updatedAt`); a 409 `helpdesk.conflict` means somebody else changed it: reload and re-apply.
  Statuses the ticket cannot take are a 409 `helpdesk.invalid_transition`. SOLVED keeps the
  conversation open (a reply is still taken); CLOSED, reached by `auto_close`, is final and read only.
- **Follow, spam, bulk**: `POST`/`DELETE …/participants`, one button, by `conversation.following`; `…/spam { isSpam }` (`moderate`);
  `POST /conversations/bulk { action, ids, params }` answers one result per id: show the failures
  beside their rows, never as one error. A row moved out of the operator's sight is `ok: true`: drop it.
- **A guest's new link** (#182 C11): on a guest's ticket (no `requesterUserId`, an address), a
  "Send a new link" action → `POST /admin/helpdesk/tickets/{conversationId}/guest-link` → 201
  `{ guestLink: { expiresAt } }`; say "Sent; the older links no longer open the ticket". A 503
  `helpdesk.guest_link_not_sent` means no email went and the guest's current link still works; a
  422 `helpdesk.not_a_guest_ticket` means hide the action. Limited to 10 in ten minutes.
- **A new ticket for somebody**: `POST /admin/helpdesk/tickets`, for an account (`userId`) or a guest
  address. The address is never matched to an account. A seller's operator may name only a customer
  the seller already knows (an accepted membership, or a conversation here the customer wrote in);
  any other id is the 422 `helpdesk.requester_not_found` of a missing one, so the picker should
  offer customers from the seller's own conversations, and fall back to a guest address. An operator
  of the instance may name any account.

**Search and tiles** (#182 C13): the back office's search box finds conversations (`global-search`),
and the dashboard offers the desk's badges as tiles (`dashboard`). A client other than the panel
reads [the operator API handbook](../helpdesk-operator-api.md).

A live chat (#183 D6), shown when the conversation's `session` is not null:

- **End**: `POST …/end`, no body. Offer it on the chat the operator serves, and to a lead
  (`helpdesk:assign`) on anybody's, a queued one included. A 409 `helpdesk.chat_not_live` means it
  had already ended (the visitor, the idle sweep): refresh. The conversation stays open for
  `helpdesk_chat_reopen_minutes`, so the thread stays writable and "convert to ticket" stays
  offered; show "chat ended" rather than moving it out of the list.
- **Transfer**: `POST …/transfer { toAgentId? , toDepartmentId?, note }`, the note required. The
  dialog's list is `GET /admin/helpdesk/operators?conversationId={id}` (with `departmentId` for an
  agent on another team, #183): a row per operator who may work it there, with a status dot
  (`status`, `present`), a load bar (`chat.load` of `chat.limit`, and whether the limit is their own,
  the team's or the default 3, `chat.limitSource`), and `takesChatNow`. Offer only rows with
  `takesChatNow: true` and grey the rest ("away", "absent", "at their limit"); for a team, offer it
  when `team.takesChatNow` is true. Those flags are the transfer's own tests, so an offered row is
  taken; a 422 `helpdesk.transfer_target_unavailable` on the field means they went away meanwhile:
  refresh the list and ask for another. The bar is the limit routing, a claim and the transfer all
  count, so a row shown full is never `takesChatNow`. To go past the limit, a lead
  (`helpdesk:assign`) assigns (`POST …/assign`), which does not count it for them: offer them that, not
  the transfer, for a full row, and never to an agent, whose assignment meets the transfer's test. The list
  is paged (`page`, `pageSize`, `total`), by name; it gives no address and no phone. The answer is `{ transfer }`, not the conversation: after a transfer to a team the
  operator is not on, close the conversation's tab (the next read would be a 404).
- **Convert to ticket**: `POST …/convert-to-ticket { subject, priority? }` → 201, the conversation
  with its ticket. Offer it on a chat with no ticket, ended or not; while the chat is live, to the
  operator serving it or a lead (`helpdesk:assign`), as the end (a 409 `helpdesk.not_assigned_to_you`
  otherwise); afterwards the ticket's fields replace the chat controls. A 409 `helpdesk.ticket_exists` means somebody converted it first.

**Live** (#182 C9, [realtime.md](../realtime.md#the-helpdesk)): subscribe on `/ws` to
`helpdesk.desk:<conversationId>` while a conversation is open, `helpdesk.queue:<departmentId>` (or
`org_<organizationId>` for the unrouted) for the list, and `helpdesk.agent:<organizationId>_<userId>`
for "mine". Each topic answers to the same predicate as the REST reads, so a refused topic is the
conversation the panel could not open either. Every write above is said there after it commits, the
operator's own included: apply an event by `seq`, and keep the REST answer for the row being edited.
A `message` event with `truncated: true` is read again by REST; `message_updated` replaces a message
already shown (a note's edit, a redaction, which then has no body and no files). Nothing is live where `realtime`
is off: poll then. `helpdesk_tickets` silences only the requester's thread, never the desk.

### `helpdesk-agent`

**Nav** the panel's header, wherever the `helpdesk` module runs and the operator holds
`helpdesk:work` (#182 C8). A status switch (`ONLINE`, `AWAY`, `OFFLINE`) and a presence dot, from
`GET /admin/helpdesk/me`; `PUT /admin/helpdesk/me/status { status }` on a switch. While any panel tab
is open, `POST /admin/helpdesk/me/heartbeat` every `heartbeat.intervalSeconds` (30; a beat lasts 75 s, so a hidden tab's throttled timer keeps the operator present): a 429 means a
second tab beat first; wait `Retry-After`. Show "connecting" while `status` is `ONLINE` and
`available` is false. Going `AWAY` keeps what the operator owns: say so beside the switch. Beside it, the
operator's live chats against their limit (`chat.load` of `chat.limit`; #183): say whether the limit
is their own, the team's (each of `departments` has its own `chat`) or the default 3. It is read
only here: a lead sets it.

### `helpdesk-settings`

**Nav** `engagement.helpdesk_settings` (in `people` where engagement is not composed; #183): a
Teams tab listing the organisation's teams, each opening these settings, and the same as a Helpdesk
tab of a team's page (`helpdesk:configure`). The item asks `helpdesk_settings.list`, so a configurer
who works no queue (no `engagement.helpdesk`) still reaches it. The team list is
`GET /admin/departments`, which asks `departments.list`: hide the Teams tab without it (the
desk's own `GET /admin/helpdesk/departments` lists only active teams, for `helpdesk:work`). **Rights:** `helpdesk_settings.list` for the item and the widgets; listing
the teams needs `departments.list`; choosing an operator to set a limit uses the picker
(`GET /admin/helpdesk/operators`), which needs `helpdesk:work`. The organisation's admin holds all
three. The routing strategy, a picker of
`strategies` from `GET /admin/helpdesk/departments/{id}/settings`, saved with
`PUT …/settings { routingStrategy }`. Explain each: `manual` (agents claim), `round_robin` (the
available member assigned longest ago), `least_loaded` (the one with the fewest open conversations).
A 422 `helpdesk.routing_strategy_unknown` means the picker is stale: reload it.

Live chat (#183 D5), in the same form and the same `PUT`: **office hours** (`officeHours`: a time
zone, weekly hours per weekday as `[start, end)` minutes, and dates that differ; empty means always
open), **queue limit** (`maxQueueLength`; empty is no limit, 0 lets no chat wait) and **chats per
operator** (`maxConcurrentChats`; empty is 3). Send a field only when it was edited; send null to
clear it. A 422 `helpdesk.office_hours_invalid` on `officeHours` names the first problem in
`fieldParams.officeHours` (`issue`, `at`): mark that row. Say beside the hours that a chat already
waiting when they close is still served.

**An operator's own chat limit** (#183), beside the team's "chats per operator": list the team's
operators from `GET /admin/helpdesk/operators?departmentId={id}` (it asks `helpdesk:work`), each with
`chat.limit` and where it comes from (`chat.limitSource`: "their own", "the team's", "the default
3"), and set one with `PUT /admin/helpdesk/operators/{userId}/chat-limit { maxConcurrentChats }`
(1 to 100; empty sends null, which falls back to the team's, else 3, for routing, a claim and a
transfer alike). It is the operator's limit in the
whole organisation, whatever team a chat comes from: say so. Only `helpdesk:configure` sets it, so
a lead with `helpdesk:assign` alone sees it read only. A 404 `helpdesk.operator_not_found` means
they can no longer work the helpdesk here: reload the list.

### `helpdesk-canned-replies`

**Nav** a Canned replies tab of the helpdesk (`helpdesk:work` for one's own; `helpdesk:configure` for
the organisation's and the teams'), and the composer's `/` picker (#182 C11). The list is
`GET /admin/helpdesk/canned-replies` (`q`, `kind=personal|shared`, `departmentId`, sort `shortcut`,
`title`, `updatedAt`): each row says `shared`, its team, and `editable`, which is the whole rule for
showing edit and delete. A form `{ shortcut, title, body per language, shared, departmentId }` posts
to the list and `PATCH`es `…/{id}`; a team needs "shared" on (422
`helpdesk.canned_team_needs_shared`); a 409 `helpdesk.canned_shortcut_taken` marks the shortcut.
Offer the three placeholders as chips (`{{requester.name}}`, `{{agent.name}}`,
`{{conversation.number}}`) and preview them with the conversation the composer has open; the server
fills them when the reply is sent with `cannedReplyId` on `POST …/messages`. Show the body in the
conversation's language, falling back to the instance's. Delete (`DELETE …/{id}`, 204) asks once: a
message already sent keeps its words.

### `helpdesk-widgets`

**Nav** a Widgets tab of `engagement.helpdesk_settings`, the helpdesk's settings
(`helpdesk:configure`), wherever the `helpdesk` module runs (#183 D2). A list from `GET /admin/helpdesk/widgets` (`state`, `q`, `sort=name`), each
row with its `state` badge (`active`, `inactive`, `revoked`). A form for `POST` and `PATCH
/admin/helpdesk/widgets/{id}`: the name; the sites (`allowedOrigins`, one exact `https://` origin a
line, at most 20: say that `https://www.shop.example` and `https://shop.example` are two sites, and
that a widget with none answers no page); the teams it offers (active teams only); the identity mode
(`anonymous`, `instance_session`, `jwt`); the offline mode; the look, the texts per locale, the
pre-chat form and the feature switches of `config`. A 422 `helpdesk.widget_config_invalid` names
each refused entry by index (`allowedOrigins.2`, `departmentIds.0`, `config.preChat.fields.1.key`):
mark that line. Show the `key` to copy, for whoever sets up the client on the site; the core serves no embed
snippet (`docs/helpdesk/widget-example/README.md` shows the calls a client makes). **Switch off** is `PATCH { isActive:
false }`, reversible. **Revoke** is `DELETE …/{id}`, final: confirm it, and show a revoked widget read
only (a write is 409 `helpdesk.widget_revoked`). **Signing secret** (for `jwt`): `POST
…/{id}/rotate-secret` behind a fresh step-up answers `secret` once; show it in a copy-once dialog and
never store it. Say that the previous secret stops working at once. `hasJwtSecret` and
`jwtSecretRotatedAt` say whether one exists and since when.
Explain the `jwt` mode beside it: the site's own backend signs, for its signed-in user, an HS256
token with this secret (the 43-character string as it is), `aud` the widget's `key`, `sub` its own
id for the user, an `exp` at most ten minutes ahead, and the widget sends it in place of a visitor
token. Link the example client (`docs/helpdesk/widget-example/`).

### `helpdesk-bans`

**Nav** a Bans tab of the desk, `engagement.helpdesk` (`helpdesk:moderate`; not under the settings, which a
`support_lead` has no item for), and a **Ban** action on a chat
whose requester is a widget visitor (#183 D9). A list from `GET /admin/helpdesk/bans` (`state`
`active` or `expired`, `visitorId`, `sort=expiresAt`), each row with the visitor's `name` (or its
site's `externalId`, or "an anonymous visitor"; with `visitor.identified` the site vouched for the
visitor, so show its name as the site's, a badge such as "signed in on your site"; without it,
nothing is known but what the visitor typed), what it `covers`, its `reason`, and `expiresAt`
("until lifted" when null); an `active: false` row is expired and kept until retention takes it. The
ban form is `POST /admin/helpdesk/bans { visitorId, covers, expiresAt?, reason? }`, with `covers` a
choice of three: **this visitor** (`visitor`), **and the address it last came from** (`address`),
**and its whole network** (`bucket`: an IPv6 /64, or one IPv4 address). Warn on the last two that a
shared address (an office, a mobile carrier) bans everybody behind it. For those two the end is
required and at most 30 days ahead: offer **1 hour, 1 day, 1 week, 30 days** (a week preselected),
never an empty date field; only **this visitor** may also be **until lifted**. Say that the visitor is **never told**: their chat simply stops working, as
if it had expired. A 422 `helpdesk.ban_invalid` names `expiresAt` (in the past, or missing or past 30 days
on an address or network ban) or `covers` (no address recorded for this visitor: ban the visitor
alone). **Lift** is `DELETE …/bans/{id}`, from
the next request; a 404 `helpdesk.ban_not_found` means somebody lifted it already: reload. No
address is ever shown: the core keeps none.

### `ugc`

**Nav** `engagement.ugc`, `engagement.ugc_reported`. Moderation queue, replies, reported items,
public profiles. An approval settles the post's open reports: they stay as history with
`reports[].resolvedAt`, and `reportCount` counts open ones only. A post its author made private is not
made public by an operator (409 `ugc.author_kept_private`; the summary carries `authorPrivate`).

### `broadcasts`

**Nav** `system.broadcasts`, for an operator who speaks for the instance (403 `broadcast.instance_only`): campaigns of one
organisation are not supported yet. Draft, audience, schedule, send, deliveries, cancel. Show an audience's `label` and `description` as they come: they are in the request's language. Its
parameter with a list of values has them in `availableAudiences[].paramOptions` (`with_identity`: the
identity providers). **`preview` sends one real message** to the
operator and may be billed; show its estimate before send. `GET …/message?locale=` answers the message as a
recipient would get it and sends nothing: use it for the on-screen preview, with the HTML in a sandboxed
frame. `skippedByReason` on the detail read counts why people were passed over; null once the delivery log
is purged. Send needs an `Idempotency-Key` and
step-up. Experimental. See [broadcasts.md](../broadcasts.md). `class` defaults to `marketing`; a `service`
broadcast needs `confirmService: true` (422 `broadcast.service_needs_confirmation`): ask the operator to
confirm that it is not marketing. A broadcast whose fan-out gave up (`FAILED`) can be cancelled. Offer
`DELETE /admin/broadcasts/{id}` on a `DRAFT` only: any other is 409 `broadcast.not_a_draft`, and is kept. A send
the queue refuses is 503 `broadcast.queue_unavailable` and the broadcast is a draft again.

## Phase 10: Data and oversight

### `reports`

**Nav** `data.reports`. Each report declares its filters, columns and drill-through, so one renderer serves all. Annotations,
export, schedules with alerts. A `from` after `to` is 422 on `from` (`report.window_reversed`). A
schedule carries `lastRun` (`status`, `finishedAt`, `errorKey`, `reason`, `delivered`, `refused`, or null
before the first firing): show a skipped or failed firing from it, not from `lastRunAt`. It carries its alert too
(`anomalyRule`, or null): show it, and send null to remove it; an edit that leaves it out keeps it (#349). The CSV of a
report is metered (30 an hour per operator, then 429 `report.csv_too_often` with `Retry-After`). A
schedule's recipient must be an active member of its organisation (400
`report_schedule.recipient_not_permitted`, with every one of them in `details.recipients [{userId, name}]`: mark each).
A schedule says whose it is (`organization {id, name}`): on one of another organisation offer no change, but "act in
<name>" (a write is 403 `report_schedule.of_another_organization`). Labels, descriptions, columns, series and the catalogue's
`categories` (the picker's headings, in order) come in the request's language (#20 D14); a `labelKey`
or `descriptionKey` of null marks a literal. So do the filters: draw the form from
`filterSchema.properties`, with `label` over the field, `description` as its hint and, where there
are `options` (`{ value, label, labelKey }`), a list to choose from. Send the property's own name and
the option's `value`. The figures a schedule may watch are `alertMetricLabels` (`{ key, label, labelKey }`): send
the `key` as `anomalyRule.metric`. A refused filter names it by its label, and `details.filter` is its
property: mark that field.

### `exports`

**A destination in use** (400 `transfer.destination.in_use`) names in `details.schedules` the schedules this operator may
open and delete, by id; `installed: false` marks one whose module is off, which the list leaves out and only its link
opens. `details.hidden` counts those a colleague must change (#349). Offer "Move to another destination" on each:
`PATCH /admin/export-schedules/{id}` `{ destinationId }`. Show `disabledReason` and a run's `reason` as they come: they
are in the operator's language, and `…ReasonKey` says which one it is. Switching a schedule on, of an export or a report,
is 409 `transfer.schedule.creator_lacks_right` / `report_schedule.creator_lacks_right` while the person who made it no
longer holds the right: offer to make a new one.

**The page `/data/exports/download/{token}`** (#349): the mail of a scheduled report links here when the instance sets
`ADMIN_APP_URL`. Sign the person in or refresh their session, keeping the address, then fetch
`GET /admin/exports/download/{token}` and hand over the file. 403 `transfer.download_refused`: the file was made for
another account; 404 `transfer.download_expired`: it is gone.

**Nav** `data.exports`, `data.export_destinations`. Every export is a job. Offer "from a saved view" where the exporter's `savedViewResource` is not null, with the views of that `resource`. Presets, destinations, schedules, quota (rows taken, and `requestLimit`: how many requests an hour are accepted). A job made from a saved view links back to it (`savedView`; a null `name` means it is gone). The filters are
`filterSchema.properties`, each with a `label` in the request's language, as in Reports. Personal columns are marked: ask for
the reason where the API does. Collect a finished file with
`GET /admin/exports/jobs/{id}/download`: only the requester may, an unfinished job is 403
`transfer.download_refused`, a file past its seven days 404 `transfer.download_expired`, and one with
personal columns 503 `transfer.download_not_recorded` when the collection cannot be audited ("Try again"). A job left
running by a dead worker ends `FAILED` (`transfer.failed_stalled`). A weekly or monthly schedule needs
`dayOfWeek` or `dayOfMonth`. The catalogue's names, descriptions and column labels come in the
request's language, each with its `labelKey` or `descriptionKey` (null for a literal); the file's
headers stay English, and a column's `key` joins the two (#20 D14).

### `imports`

**Nav** `data.imports`. Template, upload, preview with a result per row, then apply. Ask for each of `columnParams` first, by its `label`. Mark the `required` columns; where `matchAnyOf` is true, say that one of `matchColumns` is enough. Never skip the preview. An entry row whose tax
class is not there or is retired is an error on `field:tax_class` (`tax.class_not_found`, `tax.class_inactive`). A customer row
that changes a phone leaves that number unverified (#253): say so on the preview of such a row. It may carry the
default address (#66); one the customer made or changed is not overwritten, and the row says so with
`transfer.import.customer.address_kept`: a skipped row, and one that changed something else too (`action: "update"` with a `reason` in
the preview; `kept` and `keptCounts`, beside `skips` and `skipCounts`, in the result). Show it on both.
A preview once the job started is 409 `transfer.import.preview.not_previewable`. Offer "download the
refused rows": `GET /admin/imports/jobs/{id}/failures` answers the operator's own file, only the failed
rows, with a column saying why (XLSX for a spreadsheet, CSV otherwise), to correct and upload again; 404
when nothing failed. An import writes no status: a customer's block and an entry's publication are
done on their own screens. The catalogue's words come in the request's language (#20 D14); the template's
headers and the ones an upload is matched on stay English, so show the column's English label beside
the translated one where the operator prepares a file.

- **Places** (`geo.divisions`, gate `divisions.create`): the template has one `name_<locale>` column
  per enabled language beyond English, so fetch it again after a language is enabled. A skipped row
  says why: the preview's skip sample carries `reason` (`key`, `column`), and the apply's `skips`
  lists every skipped row with its row number, reason key and column (up to 200 per reason; `skipCounts` gives each reason's whole count). The keys are `transfer.import.division.skip.*`: nothing to change, edited in the panel,
  kept its own names, deleted, deleted with its parent, taken over by a pack. Localize the key and
  name the column. Link the migration note ([`docs/imports/divisions-migration.md`](../imports/divisions-migration.md))
  for operators coming from an older system.
- **A big file** (thousands of rows): preview and apply with `?background=true`. Both answer 202;
  poll `GET /admin/exports/jobs/{id}` for `status` and `progress`. The preview's 202 carries the
  token; the summary is the job's `importPreview` once it is `PREVIEWED`. The apply's outcome is
  the job's `importResult` once it is `READY` (or `FAILED`). Offer it whenever the file has more
  than a few thousand rows: the request path stops at two minutes.
- **Stop** while `status` is `RUNNING`: `POST /admin/imports/jobs/{id}/cancel`. `cancelled: true` means asked;
  keep polling for how it ended, within the next 200 rows. A preview is `QUEUED` again. An all-or-nothing
  apply is `FAILED` with `errorKey` `transfer.import.cancelled`: say that nothing was written, and offer the preview again, with no new upload. A best-effort
  one is `READY` with `importResult.cancelled`: say how many rows were applied, that they stay, and that
  the rest of the file was not tried. Say which of the two before the operator confirms.
- **A big places file, all-or-nothing** (more than 2,000 rows): the apply answers
  `409 transfer.import.division.blocking_apply` and the preview stays usable. Say what it blocks:
  while it runs, edits to places wait, and so does a customer saving an address in a place it
  renames or keys (about 12 s at 2,000 rows, 7 minutes at 30,000); reads and checkout never wait.
  Offer two ways on: **best-effort** (recommended: one row at a time, nothing held for long) or
  **all-or-nothing in a quiet window**, which sends the same token with `?acknowledgeBlocking=true`
  after the operator confirms.

### `audit`

**Nav** `system.audit`. Read only, with support visits, which are read in the same reach as the entries. One entry is `GET /admin/audit-logs/{id}` (it adds the organisation and the acting
operator of a support visit). `targetId` answers what was done to one record: link it from every record's page.
Show a row's `actionLabel`, its action named in the request's language (`actionLabelKey`, null for an action no
unit declares any more); filter by `action`, the code (#20 D14), from `GET /admin/audit-logs/actions`, which lists
the actions, by name in `actionLabels`, and the kinds of record. An act of a support visit has the same `actionLabel`. The file is the export `system.audit_logs` (`POST /admin/exports/`), with the list's filters, `targetId` included: the actor,
acting operator and metadata are its personal columns, and it reaches what the list does.
