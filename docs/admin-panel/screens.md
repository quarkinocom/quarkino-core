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
first, so that the page is branded before anybody signs in. The password-reset request answers the
same for a known and an unknown address: say "if the account exists".

### `my-account`

Profile, password and email (the current password, or step-up for the email), panel language, second
factor and passkeys, recovery codes (shown once), sessions and trusted devices, sign-in history,
notification preferences. Security lives under `/me/security`, not `/admin`.

## Phase 2: Shell and shared kits

### `shell`

- **Sidebar**: render what `GET /admin/navigation` returns: groups, items, badges, `quickCreate`. Do
  not write a menu by hand. Items carry a panel `path`: **use these as the panel's routes**, since
  search results use the same (`/commerce/orders/{id}`). `PUT /admin/navigation/preferences` pins,
  hides and reorders per operator.
- Icons are names, for the panel to map. Labels come in the language of the request (English and
  Persian today). An item the operator can open and not write to is returned without `creatable`.
- A badge that could not be counted is left out. `?badges=false` skips them.
- **User menu**: name, roles, organisation switcher (`GET /me/organizations`), my account, language,
  sign out.
- **Inbox**: `/me/notifications`, live through the stream. `/me/inbox` is another list; read both
  scenario documents before choosing.

### `global-search`

`GET /admin/search`: grouped hits, filtered by what the operator may see, each with an `adminPath`.

### `saved-views`

Named filters per list, private or shared. The query is the list's own, so a view is the URL state.

### `bulk`

`GET /admin/bulk/{resource}/actions`, then `POST` with `dryRun` first: it answers, per id, whether it would succeed and the refusal key, and writes nothing. Resources today include users,
entries, orders, coupons, media (delete, never forced), submissions, cases and case documents, UGC,
labels and customer groups. Stock is counted in bulk by a stocktake, and a balance is adjusted one
wallet at a time on purpose.

### `record-kit`

Panels for any record's page: field history with restore, timeline, remarks (internal notes) and
labels. They take a target type and an id. A history field with `valuesRecorded: false` was withheld:
say so, rather than "empty".

### `form-kit`

`GET /admin/field-metadata/*` describes the fields of a content type, form, profile, setting or spec
form: control, group, rules, whether filterable or read-only. Build **one** dynamic form renderer on
it; entries, forms, profile fields and spec forms all need it. Assist (suggestions) is experimental
and needs a model adapter on the instance.

## Phase 3: Dashboard

### `dashboard`

**Nav** `overview.dashboard`. `GET /admin/dashboard/?range=7|30|90` returns the operator's widgets
with data, `refresh=hard` skips the cache, `GET /admin/dashboard/widgets` is the catalogue of what may
be added, `PUT /admin/dashboard/layout` saves order, size (`S M L XL`), title, colour and config.

- Render by `kind`, not by key, so that a module's new widget appears without panel work: a stat, a
  time series, a list, a status, a feed. Show an unknown kind as a plain box.
- One widget may fail (`error: true`) or be stale (`stale`, `cachedAt`) while the rest are right.
  `unavailable` names placements of the saved layout that could not be shown.
- `configSchema` in the catalogue is enough to build each widget's settings form.
- Today there are sales, orders, wallet, tax, users, content, translation, leads, cases, UGC,
  security, audit and system widgets.

## Phase 4: Settings and everything configurable

### `settings`

**Nav** `system.settings`. Grouped by `group`, rendered by `type` (text, number, boolean, URL, email,
phone, image, select). `overridable` and `overridden` describe an organisation's override, and
`DELETE …/override` returns it to `instanceValue`. `isPublic` settings reach `GET /config/`.

### `features`

**Nav** `system.features`. Switches with dependencies (`dependsOn`, `dependents`) and a `core` flag for those that stay on. Warn
before switching one off: its routes become 404, and navigation must be read again.

### `roles`

**Nav** `people.roles`. Roles, their capabilities, which accounts hold them and until when (a grant may end). `level` ranks
them; a system role is marked. `permissions/explain` is a good "why can't they?" tool here.

### `organizations`

**Nav** `people.organizations`. Organisations, members, invitations, storefront keys. The storefront key identifies, it is not a
secret.

**Teams** (`/admin/departments`, `departments:manage`, experimental) is a tab of the acting
organisation: its departments by order, each with its member count; create (a lower snake case key,
a name per language), rename, deactivate, delete. Delete is refused with the count while a record
still refers to the team (409 `department.in_use`): offer deactivation instead. A team's member list
shows leads first and marks a member whose membership has lapsed (`inForce: false`); the picker
offers only active members of the organisation, and removing someone from a team leaves their
membership. Removing a member from the organisation takes them off its teams.

### `notifications`

**Nav** `system.notifications`. Channels (the form comes from `configFields`; a secret is never
returned: leave it out of the PATCH to keep it, and ask for it again when a field it belongs to, such as
SMTP's `host`, changes, which is otherwise 422), verify and test; events
with their channels, order and fallback steps; templates per channel and language with preview, reset
and test send (the preview's `collapseKey` is declared for a push and never filled: it is set at send); reminders. **Test send delivers for real.** Where the opt-in `chat_bots` module runs: a
bot's webhook (a rotation each time) and the updates it could not place, a payment first among them.
The **delivery log**
is `GET /admin/notifications/deliveries/` (by event, channel kind, status, account and date) and
`GET /admin/notifications/deliveries/{id}` (each try, with its cost and whether the gateway confirmed it).
The address is masked and there is no message in it; it is the instance's outbox, so an operator acting in
another organisation gets 403. There is **no resend**: the text to send is not kept, and a code must
never be sent again. Experimental.

### `security`

**Nav** `system.security`. Sign-in attempts, sensitive actions, address blocks. A block
needs an expiry; show the address before confirming.

### `documents`

**Nav** `system.documents`. Versioned legal texts with publish. A published version is not edited:
make another.

### `profile-fields`

**Nav** `people.profile_fields`. Extra fields on a person, with deactivate beside delete.

### `upload-policies`

**Nav** `system.upload_policies`. Types, sizes, privacy and renditions per use. `simulate` tries a description of a file;
`regenerate` rebuilds renditions.

### `storage`

**Nav** `system.storage` (`storage.view`; changes need `storage.config`, from `storage:configure`). Read
`GET /admin/storage/status` first: the active and private locations, every location with whether it
answered and how many objects of each kind it holds, and rows that name no location yet (zero after an
upgrade). Locations set here are S3-compatible; the credential is write-only (`credentialsSet`, a
fingerprint). Send `revision` with a change. A location that holds objects keeps its endpoint and
bucket and cannot be removed: say so before the operator types. **Test** answers which of write, look
up and delete failed; show `put.error` etc. as the store said it. **Private location** takes a private
location or null (follow the active one). The active location has no control here: it changes when a
migration between locations completes. Only an operator acting for the instance reaches this screen
(`storage.instance_only` otherwise). Design: [D-010](../decisions/D-010-storage-locations.md).

**Fallback** and **Mirror** (`storage.config`) each take a location other than the active one, or null.
Say what each does next to it: the fallback answers reads a location is missing (counted, logged), and
the mirror repeats every write and delete (never a public location). **Migrations** (`storage.process`,
from `storage:migrate`): a form with source, target, "count only" (`dryRun`) and "switch to the target
when done" (`activate`). Offer the dry run first and show its per-kind counts (`tables`). Poll
`GET /admin/storage/migrations/{id}` while it is `QUEUED` or `RUNNING`, and show:

- rows moved of `rowsTotal`;
- rows taken again (`rowsSkipped`), rows failed (`rowsFailed`) and `lastError`;
- objects and bytes copied (`bytesCopied` is a decimal string).

**Cancel** stops between rows. **Remove the source's copies** (`storage.destroy`) appears only on a
`COMPLETED` migration that was not a dry run and has no `sourceDeleteRequestedAt`. Confirm it by
typing the source's name. A 409 `storage.source_in_use` names what still points at the source.
The removal may finish later than the 202 (#178): it first moves the rows written to the source
after the migration's last pass, and keeps any file written there in the last hour, which an hourly
job then settles. Show "removing" until `sourceDeletedAt` is set, with `sourceObjectsDeleted` so far.

### `currencies`

**Nav** `system.currencies`. Currencies and rates. A minor unit does not change while amounts depend on it.

### `divisions`

**Nav** `system.divisions`. Countries to cities, as a tree with move, reorder and translation.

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
  - The gate is `division_packs.*`, reached by `settings:manage`.
- **Import places** (a link to the Imports screen with `geo.divisions` chosen): an operator's own
  places from a spreadsheet, with the template and the [sample](../imports/divisions-sample.csv). A
  place it wrote shows `sourceKey` `custom:<key>`; say "From a spreadsheet". **Export places** is the
  export `geo.divisions` (`divisions.export`), which reads back as "nothing to change".

### `payment-methods`

**Nav** `commerce.payment_methods`. Offline and gateway methods, with restore after delete. Credentials are write-only.

### `shipping`

**Nav** `commerce.shipping`. Carriers, zones, methods, rates, delivery windows and slots. See
[shipping.md](../shipping.md).

### `tax`

**Nav** `commerce.tax`. Classes, zones, rates, a customer's tax profile, VAT id check; `resolve` shows which rate applies and
is worth a small calculator. A class, a zone and a rate are each read by id; a rate is retired by `isActive` or an end date;
a zone no rate names is deleted (`DELETE /admin/tax/zones/{id}`, experimental). Gap D7, what is left: a class cannot be
deleted or deactivated (products name it, and it has no `isActive`).

### `order-workflow`

**Nav** `commerce.order_workflow`. States and transitions of an order. Behaviour follows a state's flags, not its key: show the flags.
See [order-workflow.md](../order-workflow.md).

### `service-clients`

**Nav** `system.service_clients`. Machine accounts and keys. A key is shown once. Experimental. A client is retired by `status: DISABLED` and a key by revoking it; there is no hard delete. See
[service-clients.md](../service-clients.md).

### `webhooks`

**Nav** `system.webhooks`. Endpoints, subscribed events, deliveries with resend, secret rotation, test. A secret is shown once.
Experimental. See [webhooks.md](../webhooks.md).

### `links`

**Nav** `content.links`. Redirects, a report of not-found addresses (turn one into a redirect), link checks, short links with
clicks and a QR code.

### `instance`

**Nav** `system.instance`, `system.retention`, `system.realtime`. Version and modules, the queues with their failed jobs and a retry,
extension points, retention rules with a dry run, live connections.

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
Everything later renders from this, so build the field editor with the same `form-kit`. A field in
use is deactivated, not deleted: `isActive: false` on a type, and there is no hard delete of a type.

### `taxonomies`

**Nav** `content.taxonomy`. Trees of terms, drag to reorder, translation per language.

### `spec-forms`

**Nav** `content.specs`. Specification sheets: groups, keys, translations.

### `layout-templates`

**Nav** `content.layout_templates`. Reusable page layouts; `capture` makes one from an entry.

## Phase 6: People

### `users`

**Nav** `people.users`. List with search and export; a page per person with roles, sessions, activity,
addresses, orders by way of the orders list, wallet and groups. Deactivate, merge (`absorb`: cannot
be undone, experimental), change email, impersonate. Deletion erases personal data: ask twice. Privacy
requests (exports, postponed erasures, due and overdue) are in `GET /admin/privacy/requests`, read only,
experimental. Outside identities are in the user's detail; an operator unlinks one and can never link one.

### `customer-groups`

**Nav** `commerce.customer_groups`. Groups, price lists, and a customer's groups and memberships.

## Phase 7: Content

### `entries`

**Nav** `content.entries`. The largest screen; build it in this order:

1. list per type with `GET /admin/entries/filters` driving the filters;
2. create and edit, rendered from field metadata, with `data` errors per field (422);
3. publish, unpublish, schedule, duplicate, restore, pin, parent;
4. terms, specs, prices;
5. blocks, rows and layout;
6. versions with rollback, incoming references before a delete, a preview token;
7. translations: link, coverage, machine translate.

`effective` shows the inherited result. Pricing and specs appear only where the type has them.

### `media`

**Nav** `content.media`. Library with upload ([foundation.md](foundation.md#files)), focal point, video
poster, usages (show them before a delete), orphans. Build the picker as a component: many screens use
it. Alt text, title and caption (a map per locale) and the folder are edited with `PATCH /admin/media/{id}`;
the library is searched with `q`, `folder`, `unfiled` and `mimeFamily`, and `GET /admin/media/folders`
feeds a folder picker. Experimental. Every asset carries `isPrivate`; a private one answers `url` null,
and so do each size and the video's cover (#178). Branch on `isPrivate`, never build an `<img>` from a
private asset, and draw an icon by kind in the library and the picker. A private file has no public address: to open one, `POST /admin/media/{id}/private-link`
(`media:private_link`, plus the permission of the file's content) answers a `url` good for a few
minutes; open it in a new tab without the session cookie. A case document, a submission's file and a
payment receipt are opened from their own record (409 `media.private_link_opened_elsewhere`).

### `menus`

**Nav** `content.menus`. A tree of items, drag to reorder.

### `collections`

**Nav** `content.collections`. Hand-ordered sets of entries.

### `translation`

**Nav** `content.translation`. Coverage, translate a record, bulk with an **estimate first** (it costs money), review queue, glossary
with import, memory. Partly experimental. Which languages exist is the [`languages`](#languages)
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

### `transactions`

**Nav** `commerce.payment_transactions`, `commerce.refund_attempts`. Offline payments with a receipt to confirm or reject; refund attempts to resolve by hand. A row's `reason` is shown as `GET /admin/payments/transactions` gives it: an operator's own words, or, for a gateway attempt the scheduled re-check closed (#174), a sentence already in the operator's language. A filter on `opsFlag=payments.recheck_unresolved` is the list to work: attempts the bank never answered for, to look up in the gateway's panel and confirm here or return there.

### `reservations`

**Nav** `commerce.reservations`. Extend, release, convert to a draft order (the draft's version in `If-Match`).

### `claims`

**Nav** `commerce.claims`. Returns: list, inspect, decide, transition. An operator opens one for a customer, and
the reasons are edited. Gap D6: the flow (states and moves) is not editable.

### `inventory`

**Nav** `commerce.inventory`. Per product: units, movements, thresholds, reasons; find an item by serial. Retire rather than delete.
Stock across every product, and stocktakes: open, count, close, abandon.

### `coupons`

**Nav** `commerce.coupons`. Coupons, and rulebooks with preview and publish.

### `campaigns`

**Nav** `commerce.campaigns`. Timed price changes.

### `membership-plans`

**Nav** `commerce.membership_plans`. Plans, categories, entitlements. A customer's memberships are on their page, granted and revoked there; every customer's are in
`GET /admin/memberships/` (plan, status, source, customer, `expiringBefore`, with `status=ACTIVE` for who is about
to lose one). Experimental.

### `wallets`

**Nav** `commerce.wallets`, `commerce.wallet_deposits`, `commerce.wallet_top_up_products`. Balance, ledger, status; adjusting a
balance is its own capability and is audited. Deposits (experimental) and top-up products. See
[wallet.md](../wallet.md).

## Phase 9: Engagement

### `submissions`

**Nav** `engagement.leads`. Read, status, reply, export.

### `forms`

**Nav** `engagement.forms`. Forms and reusable form fields.

### `newsletter`

**Nav** `engagement.newsletter`. Subscribers and export. Gap D7, still open: read only. No one-subscriber read, no unsubscribe on a person's behalf and no removal; each needs a decision (a new permission, and whether removing an address may drop the proof of its opt-out).

### `cases`

**Nav** `engagement.cases`, `engagement.case_documents`. Queue, assign, status, review of private
documents. A download goes through a short token: never a permanent link.

### `ugc`

**Nav** `engagement.ugc`, `engagement.ugc_reported`. Moderation queue, replies, reported items,
public profiles.

### `broadcasts`

**Nav** `system.broadcasts`. Draft, audience, schedule, send, deliveries, cancel. **`preview` sends one real message** to the
operator and may be billed; show its estimate before send. Send needs an `Idempotency-Key` and
step-up. Experimental. See [broadcasts.md](../broadcasts.md).

## Phase 10: Data and oversight

### `reports`

**Nav** `data.reports`. Each report declares its filters, columns and drill-through, so one renderer serves all. Annotations,
export, schedules with alerts.

### `exports`

**Nav** `data.exports`, `data.export_destinations`. Every export is a job. Presets, destinations, schedules, quota. Personal columns are marked: ask for
the reason where the API does.

### `imports`

**Nav** `data.imports`. Template, upload, preview with a result per row, then apply. Never skip the preview.

- **Places** (`geo.divisions`, gate `divisions.create`): the template has one `name_<locale>` column
  per enabled language beyond English, so fetch it again after a language is enabled. A skipped row
  may be a place the operator edited or deleted in the Divisions screen since the last import: say
  so beside the skip count ("places edited since are left as they are"), since the row itself says
  no more. Link the migration note ([`docs/imports/divisions-migration.md`](../imports/divisions-migration.md))
  for operators coming from an older system.

### `audit`

**Nav** `system.audit`. Read only, with support visits. One entry is `GET /admin/audit-logs/{id}` (it adds the organisation and the acting
operator of a support visit). The file is the export `system.audit_logs` (`POST /admin/exports/`): the actor,
acting operator and metadata are its personal columns, and it reaches what the list does.
