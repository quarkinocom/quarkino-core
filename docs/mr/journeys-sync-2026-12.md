# Journeys and panel screens brought up to date (2026-12-23)

The ledger behind the pull request that checked the user journeys (`docs/journeys/`) and the admin panel's screens
(`docs/admin-panel/`) against every change since they were written (commit `74e89f42`, 2026-12-16). Each line was
read in the code of `main` on 2026-12-23, not run. History, not instructions.

## Change sections of `docs/api-versioning.md`

Every section added or edited since `74e89f42`, by its line in `docs/api-versioning.md` on that day. Each verdict names the folder
that checked it (`panel` is `docs/admin-panel/`). "not for these folders" means the section names no operation the folder tells.

### Line 7: Before 1.0.0

- policy of the contract before 1.0.0; no operation changes · checked, nothing in the journeys or the panel tells it

### Line 111: What `info.version` says

- **03, 04**: "What `info.version` says" · checked, already right · running-the-instance J1 already tells the running build's version

### Line 124: An error key is contract, from 1.0.0

- policy: error keys are contract from 1.0.0 · checked, nothing to change

### Line 200: What counts as breaking

- policy table · checked, nothing to change

### Line 357: The install tier may grant a capability no role holds by default (#5: F-232)

- **01, 02**: "Install tier may grant an unassigned capability" · changed: 02-people/roles-of-a-person.md · the capability row names the `instance:manage` exception
- **03, 04**: "The install tier may grant a capability no role holds (F-232)" · changed: roles.md, change-history.md · the dead ends for `UNASSIGNED_BY_DEFAULT` (and `history:search`) replaced by "a holder of `instance:manage` grants it"; `PUT /admin/users/{id}/roles` is 02-people

### Line 364: A bulk result no longer carries a fault's text, and a sale-rules diff names `enabled` (#7: F-083, F-043)

- **03, 04**: "A bulk result no longer carries a fault's text (F-083, F-043)" · changed: bulk-actions.md · the generic sentence and key for a fault; the sale-rules row is not for these folders
- **05, 12, 14**: "A bulk result no longer carries a fault's text, and a sale-rules diff names `enabled`" · changed: 05-content-model/sale-rules.md · F-043 partly: the diff names `enabled`, the preview still ignores it. The bulk part is not for these folders

### Line 373: Baskets, codes, campaigns and delivery slots do what they say (#12: F-128 to F-132, F-136, F-138, F-139, F-141 to F-143, F-145, F-147, F-148)

- **01, 02**: "Baskets, codes… (F-145)" · changed: 02-people/tax-profile.md · a re-saved number keeps its confirmation
- **11**: "Baskets, codes, campaigns and delivery slots" · changed: draft-delivery-and-finalising.md · free-shipping code now zeroes the desk's fee (J2 row)
- **09**: "Baskets, codes, campaigns and delivery slots" (F-148 part, "every price" row) · changed: browsing-the-shop.md, price-lists.md · the list half of the claim does not hold in production (see F-148); journeys say what does happen
- **10**: "Baskets, codes, campaigns and delivery slots do what they say" · changed: coupons.md, coupon-rulebooks.md, campaigns.md, customer-tax-and-vat-ids.md · free shipping, pieces in the preview, coupons off closes campaigns, the unchanged number keeps its confirmation
- **10**: "Baskets, codes, campaigns and delivery slots…" · changed: shipping-methods-and-offers.md (category, maxOffers, last tier), delivery-windows-and-slots.md (409 `shipping.slot_booked` / `shipping.method_booked`) · the shipping and slot rows checked in code and told
- **05, 12, 14**: "Baskets, codes, campaigns and delivery slots do what they say" · changed: 12-buying/cart.md, codes-in-the-cart.md · F-128 to F-132 checked; shipping, tax and campaign rows not for these folders

### Line 388: Checkout, downloads, tax and promotions, second part (#12: F-133 to F-135, F-137, F-140, F-144, F-146, F-203, F-209 to F-213)

- **01, 02**: "Checkout, downloads, tax… second part (F-146)" · checked, already right
- **11**: "Checkout, downloads, tax and promotions, second part" · changed: draft-delivery-and-finalising.md · `shippingMethodKey` on `PUT …/shipping`
- **10**: "Checkout, downloads, tax and promotions, second part" · changed: coupons.md, coupon-rulebooks.md, campaigns.md, tax-classes-and-zones.md, tax-rates.md · gift rule kept when unchanged, publisher may use the writer's view, type ceiling, ZERO/EXEMPT classes, rate delete told in J2
- **10**: "Checkout, downloads, tax and promotions, second part" · changed: carriers.md (`shippingMethodKey`, `checkout.shipping_service_required`), delivery-windows-and-slots.md (who books), shipping-zones-and-rates.md (`shipping_free_zone` removed) · the old first-service choice and "operator only" booking corrected
- **05, 12, 14**: "Checkout, downloads, tax and promotions, second part" · changed: 12-buying/checkout.md, downloads.md, invoices.md · F-133, F-134, F-135, F-140, F-203; the tax and promotion rows are not for these folders

### Line 408: A draft order changes whole or not at all (#10: F-116 to F-122, F-125, F-204)

- **11**: "A draft order changes whole or not at all" · changed: draft-delivery-and-finalising.md · F-118 place; rest already right

### Line 604: Reach checks: a module's capability, a serial's cost, a desk line, a mention (#5: F-233, F-073, F-084, F-034)

- **03, 04**: "Reach checks (F-233, F-073, F-084, F-034)" · changed: roles.md, remarks.md · module capabilities pass the body schema; mention rows corrected; inventory and desk rows not for these folders
- **11**: "Reach checks" · changed: starting-a-draft.md, draft-lines-and-prices.md, holds.md · unpublished piece refused without `order_desk.unpublished.create` at all three doors
- **09**: "Reach checks: a serial's cost" · changed: serials-and-warranty.md · cost only with `inventory_cost.view`, several organisations → acting one or 409

### Line 613: An import no longer writes a status, and its refusals are 400s (#7: F-075–F-079, F-194, F-250–F-252)

- **15**: "An import no longer writes a status, 400s" · changed: imports.md, README.md · importer table, map, preview/apply refusals (400 keys, 404 lost right, 409 not_previewable, purged file), failures route

### Line 698: The content model stops losing data on edit (issue #13)

- **06**: "content model stops losing data (#13)" · changed: specs-and-comparison.md · `PUT …/specs` keeps the answers of keys outside the current sheet (F-179). The other operations are not for this folder
- **07, 08**: "Content model stops losing data (#13)" · changed: building-forms.md · `requiredByDefault` default and 422 `form.field_inactive` rows; kept-on-form noted as deliberate
- **05, 12, 14**: "The content model stops losing data on edit" · changed: 05-content-model/content-fields.md, content-types.md, field-sets.md, spec-groups-and-keys.md · F-173 to F-179 and F-229

### Line 717: The document says once what a generated client needs (#86, #87, #91)

- **06**: "document says once what a client needs" · changed: entry-prices.md · the too-large row now names `money.amount_too_large` and the ceiling. Documentation only
- **09**: "The document says once what a generated client needs" · not for these files · no operation told in my five files
- **09**: "The document says once what a generated client needs" · not for these folders
- **10**: "The document says once what a generated client needs" · not for these files · names no operation told in them
- **10**: "The document says once what a generated client needs" (rates) · changed: shipping-zones-and-rates.md · the 422 for a huge amount now names `money.amount_too_large` and the documented maximum 2147483647; a change in the document only
- **13, 00**: "generated client needs" · checked, already right · wallet ceilings stay 422 `wallet.amount_too_large`
- **05, 12, 14**: "The document says once what a generated client needs" · checked, already right · description only; nothing these journeys tell changes

### Line 768: Editorial and assist repairs (#14 — F-180 to F-190, F-224 to F-226, F-261)

- **03, 04**: "Editorial and assist repairs" · changed: assist.md, translating-records.md, running-the-instance.md · providers configurable, F-187 demotion, F-188 sweep (QUEUED too), F-189 second press; F-190, F-261 checked
- **06**: "Editorial and assist repairs (#14)" · changed: finding-and-writing-entries.md, blocks.md, rows-and-layout.md, versions-trash-and-restore.md, translations.md, album-downloads.md · F-180/181/182/183/184/185/187/188/189/225 told as today. F-186 and F-224 were already right. F-190, F-226 and F-261 are not for this folder

### Line 878: Reports: the CSV is metered, schedules speak for their organisation, an expired answer is computed again (#7: F-080, F-081, F-082, F-255, F-256)

- **15**: "Reports: CSV metered, schedules for their organisation" · changed: reading-reports.md, report-schedules.md · 429 csv_too_often, recipients in the schedule's organisation, impersonal files, alert audience, expired answer queued again

### Line 892: Exports: a schedule's reason, a firing's own file, and the panel's file collected by its job (#7: F-247, F-248, F-249)

- **15**: "Exports: a schedule's reason, a firing's own file" · changed: export-schedules.md, exporting-a-list.md, report-schedules.md · reason_not_required, no queued twin, jobs/{id}/download

### Line 902: Catalogue: a rate the column holds, a price list's delete warned, the stale-rate setting read, the waitlist mail kept (#8: F-149, F-150, F-216, F-218, F-219)

- **09**: "Catalogue: a rate the column holds, a price list's delete warned, the stale-rate setting read" · changed: currencies-and-rates.md, price-lists.md · rate validation and rounding, stale setting keys, delete 409 `price_list.has_prices` / `?force=true` / count in audit
- **09**: "Catalogue: the waitlist mail kept" · changed: back-in-stock-waitlist.md · rejoin mailed again, absolute `shopUrl`/`leaveUrl`

### Line 938: Money recorded at the desk, and the payment link: what each may now refuse (#9: F-107 to F-112, F-206)

- **11**: "Money recorded at the desk, and the payment link" · changed: taking-the-money.md, closing-and-reopening.md · J1 draft link 409, J3 rows (no key, key reuse, draft/ended/closed, date window, a keyed retry drives the move, an unkeyed one is stranded); a reopened order still refuses a new payment with `order_payment.order_ended`
- **05, 12, 14**: "Money recorded at the desk, and the payment link" · changed: 12-buying/paying-an-order.md · F-206 redirectUrl; the desk rows are 11-order-desk

### Line 952: An operator cancels, and money received by hand goes back by hand (#9, #10, #59: F-199, F-101)

- **11**: "An operator cancels" · changed: draft-delivery-and-finalising.md, editing-a-placed-order.md, refunds.md · operator cancel with a reason; working-an-order.md and refunds.md J3 already right

### Line 993: Paying an order and settling it: the paid attempt, a part refunded, a resumed amount (#9: F-102 to F-106, F-169)

- **13, 00**: "paid attempt, part refunded, resumed amount" · changed: paid-online.md, paid-by-transfer.md, payment-review.md, order-and-time.md, notices-from-outside.md · resume only for what is owed (F-106), refused transfer can be sent again (F-105), cancel refused with a receipt waiting (F-104), outgoing not confirmable (F-169), part refunds (F-103)
- **05, 12, 14**: "Paying an order and settling it" · changed: 12-buying/paying-an-order.md, own-orders.md · F-102 to F-106: second method, deposit, receipt waiting, 422 order.cancel_receipt_waiting

### Line 1036: Claims and refunds: an unanswered refund holds the order, and a return counts quantities (#9: F-099, F-100, F-126, F-127)

- **11**: "Claims and refunds: an unanswered refund holds the order" · changed: refunds.md · second press after ERROR is 409 `refund_resolution.attempt_unanswered`
- **05, 12, 14**: "Claims and refunds: an unanswered refund holds the order, and a return counts quantities" · changed: 12-buying/asking-for-a-return.md, return-desk.md · counting by quantity (409 claim.quantity_exceeds_unclaimed), 409 claim.order_not_paid / claim.not_eligible; refund-attempt rows are for 11-order-desk

### Line 1074: Finalising a return: the refund leaves once, splits once, records what moved, and takes back what the lines granted (#9: F-096, F-097, F-098, F-207, F-195)

- **13, 00**: "finalising a return" · changed: return-and-refund.md, order-and-time.md, side-effects.md, membership-life.md · refund keyed by claim (F-096), one split (F-097), refundsShipping, lines' grants revoked (F-195)
- **05, 12, 14**: "Finalising a return: the refund leaves once, splits once..." · changed: 12-buying/return-desk.md (and return-reasons.md already right) · keyed refund and 409 refund_resolution.attempt_in_flight, split, refundedMinor, refundsShipping, revoked grants

### Line 1106: Reminders, broadcasts, channel tests, push and cases do what they say (#16: F-235 to F-245, F-253, F-254)

- **03, 04**: "Reminders, broadcasts… push" · changed: site-bootstrap.md · `GET /config/` lists `push.vapidPublicKey`; the other rows not for these folders
- **15**: "Reminders, broadcasts ... and cases" · changed: case-desk.md, own-cases.md · case takes its entry's organisation; one notice per move and per resubmission
- **05, 12, 14**: "Reminders, broadcasts, channel tests, push and cases do what they say" · changed: 14-messaging/reminders.md, broadcasts.md, channels.md, delivery-log-and-tracking.md, push-devices.md (cases not for these folders) · membership.expiring, put-off job, 503 broadcast.queue_unavailable, test destinations, `&amp;`

### Line 1125: A block on one action refuses that action, and a forged session lifts no block (#4: F-001, F-002)

- **01, 02**: "A block on one action refuses that action…" · changed: 01-access/abuse-control.md · an action block refuses its routes even with a session; a forged token lifts nothing

### Line 1136: What the public may read: one gate for every surface of an entry, and nothing personal cached (#6: F-052 to F-058, F-085)

- **01, 02**: "What the public may read" · changed: 02-people/my-home.md · announcements and FAQ are the public read in the request's language; savedCount counts readable entries
- **06**: "one gate for every surface, nothing personal cached (#6)" · changed: comments-and-reviews.md, reading-the-site.md, specs-and-comparison.md · 404 for members-only and other-storefront entries, private cache for signed-in threads, 404 and 429 on the attachment upload
- **07, 08**: "What the public may read (#6)" · changed: answering-a-form.md, searching-and-saving.md · storefront 404 for forms; saved articles readable-only, 400 on members/role entries; escaped snippet
- **09**: "What the public may read ... nothing personal cached" (GET /catalog/*) · changed: browsing-the-shop.md · Cache-Control and Vary per reader

### Line 1194: Every proof of a secret counts toward one lock, and a risk challenge is not a sign-in (#4: F-003, F-005, F-007, F-012, F-017, F-018, F-020)

- **01, 02**: "Every proof of a secret counts toward one lock…" · changed: authenticator-and-recovery.md, password-and-step-up.md, administrator-access.md, signing-in.md, second-step.md · proof lock rows; risk challenge before the second step; code door in the ledger

### Line 1207: Every sensitive action counts its failures, and a payment start can be refused (#4: F-260)

- **01, 02**: "Every sensitive action counts its failures" · changed: signing-in.md, administrator-access.md · `auth.otp_request` and `auth.password_reset` counting and 429
- **07, 08**: "Sensitive actions count failures (F-260)" · changed: answering-a-form.md · 429 row for `engagement.form_submission` / `media.public_upload`
- **13, 00**: "sensitive actions count failures" · changed: paying-for-a-record.md (row, item 9), paid-online.md · 429 once `commerce.payment_attempt` (10/60 min) trips; failed returns count
- **05, 12, 14**: "Every sensitive action counts its failures, and a payment start can be refused" · changed: 12-buying/paying-an-order.md · the 429 of commerce.payment_attempt

### Line 1252: Changing an account's second factors needs a step-up; Google obeys the sign-up and method switches (#4: F-006, F-009, F-019, F-021)

- **01, 02**: "Second factors need a step-up; Google obeys…" · changed: authenticator-and-recovery.md, passkeys.md, signing-in.md · 403 STEP_UP_REQUIRED rows, passkey audit and notices, Google 401/403 rows

### Line 1278: The admin's own login email moves in two phases (#4: F-004)

- **01, 02**: "The admin's own login email moves in two phases" · changed: administrator-access.md, signing-in.md (J6: a followed change link is audited `user.email_change`); 02-people/my-profile.md · pending change, pendingEmail, notices, audit when followed

### Line 1321: Ended sessions stay ended, and a support visit cannot reach the account's own identity (#4: F-010, F-011, F-013, F-016)

- **01, 02**: "Ended sessions stay ended…" · changed: sessions.md, identities-and-hand-off.md, README.md; 02-people/support-visits.md · refresh_invalid vs refresh_reused, disabled account revoked, denylist prefixes

### Line 1340: A restore is asked what an edit is asked, and history stays inside its organisation (#5: F-035–F-038)

- **03, 04**: "A restore is asked what an edit is asked (F-035–F-038)" · changed: change-history.md · J2's refusals (403 group right, 403 `history.restore_belongs_to_the_instance`, 409 truncated / creation / no longer valid / secret), text stays text, audit row; J3 left out of other organisations

### Line 1358: People, consent and personal data: what each request may now do with them (#6: F-059, F-060, F-062 to F-064, F-067 to F-072, F-074, F-086, F-089, F-172, F-258, F-259)

- **01, 02**: "People, consent and personal data" · changed: sessions.md (sign-out removes push registrations); 02-people/my-profile.md, create-and-correct-an-account.md, public-profile.md, privacy-and-retention.md, close-reopen-and-erase-an-account.md, README.md
- **07, 08**: "People, consent and personal data (#6)" · changed: answering-a-form.md, newsletter.md · guest gets no thank-you; opt-out stands until link; confirm links the account; F-074 already right
- **09**: "People, consent and personal data" (warranty register) · changed: serials-and-warranty.md · the e-mail-not-the-order's case added to the one refusal
- **13, 00**: "people, consent and personal data" · changed: data-copy-and-erasure.md, visitor-guest-account.md, paid-online.md · proved address only (F-089), copy kept on refused erasure (F-172), storefront link, stale build FAILED after an hour
- **05, 12, 14**: "People, consent and personal data" · changed: 14-messaging/preferences-and-opt-out.md, push-devices.md · merged patch, opt-out link not tracked, registration per session; other rows not for these folders

### Line 1395: The customer's order and the subscriber file: two narrowings spec:diff calls breaking (#6: F-061, F-065)

- **07, 08**: "Customer's order and subscriber file (#6)" · changed: newsletter.md · `newsletter.export` and `newsletter:view`
- **05, 12, 14**: "The customer's order and the subscriber file" · changed: 12-buying/own-orders.md · the customer order allow-list (F-065)

### Line 1413: Money in, money out: webhook claims, wallet reversals, payment codes (#11: F-162 to F-171)

- **13, 00**: "money in, money out" · changed: paying-for-a-record.md, topping-up.md, paid-online.md, wallet-top-up-and-spending.md, side-effects.md · F-162 to F-171 told as done; F-165 partly

### Line 1438: A trail names only the parents its reader may read (#6: F-653; #14: F-396)

- **06**: "trail names only readable parents" · changed: reading-the-site.md · J5 row covers cutting at a draft, deleted, members-only or other-organisation parent

### Line 1495: Ranks and reach on grants, members and organisations (#5: F-025–F-033)

- **01, 02**: "Ranks and reach on grants…" · changed: 02-people/roles-of-a-person.md · promotion rank, capability check on grants, erased account 404
- **03, 04**: "Ranks and reach on grants, members and organisations (F-025–F-033)" · changed: organization-members-and-invitations.md, organizations.md, roles.md · rank on member acts, live-only admin count, 410 suspended membership, retired key makes nothing, 403 key/status, reassignment keeps end dates and asks holding; `/admin/users/...` rows are 02-people

### Line 1540: Instance-wide records are the instance's to change, and a row behind its own capability stays behind it (#5: F-041, F-042, F-044 to F-046)

- **03, 04**: "Instance-wide records…" · changed: translating-records.md, settings.md, translation-review.md · 403 `translation.rows_are_the_instances`, 404 for unreachable settings, declared-group 403/422, review queue narrowed
- **06**: "instance-wide records… row behind its capability" · changed: translations.md · hidden sisters are not listed or offered as missing. The review queue and settings are not for this folder
- **07, 08**: "Instance-wide records (#5)" · changed: building-forms.md · F-041 numbered; translation of questions 403 `translation.rows_are_the_instances`
- **05, 12, 14**: "Instance-wide records are the instance's to change" · changed: 05-content-model (all record files and README) · 403 `…_are_the_instances` keys

### Line 1586: An entry's other reads withhold what its own read withholds (#5: F-047 to F-051)

- **06**: "an entry's other reads withhold" · changed: versions-trash-and-restore.md, blocks.md · version `data` is redacted, and files are checked against the entry's own organisation. Effective, duplicate and translationOf were already right

### Line 1596: Search matches and quotes only what the public may read (F-654)

- **07, 08**: "Search matches only public fields (F-654)" · changed: searching-and-saving.md · index and snippet from public fields; rebuild in the same transaction

### Line 1617: A counted unit is held and sold by quantity (#8: F-092)

- **11**: "A counted unit is held and sold by quantity" · changed: starting-a-draft.md, draft-lines-and-prices.md, holds.md · quantity holds, F-092 item
- **09**: "A counted unit is held and sold by quantity" · changed: stock-movements.md · map: a sale and a cancel move the line's quantity; J2 Result: a counted unit's availability follows count and holds

### Line 1632: Stocktakes, returns and warranties (#8: F-094, F-095, F-215)

- **09**: "Stocktakes, returns and warranties" · changed: stocktakes.md · a unit on another open count is 409 `inventory.stocktake_unit_already_counted` (its message names the open count; `params` is not in the body); the warranty read already told
- **05, 12, 14**: "Stocktakes, returns and warranties" · changed: 12-buying/return-desk.md · F-095 returned_in then written_off or back on the shelf; stocktakes and warranties not for these folders

### Line 1641: Editing a placed order: computed again, refused on a draft, one code at a time (#10: F-113 to F-115, F-123, F-200, F-508, F-637)

- **11**: "Editing a placed order" · changed: editing-a-placed-order.md · `address: null` 400 key; the rest already right

### Line 1652: An order acts on its own holds only (#8: F-090, F-091, F-124)

- **11**: "An order acts on its own holds only" · changed: holds.md, editing-a-placed-order.md, draft-delivery-and-finalising.md, taking-the-money.md · release by id, `stock_unavailable_at_sale`, holds end with the order, F-124 race, a draft's end follows an extended hold
- **05, 12, 14**: "An order acts on its own holds only" · changed: 12-buying/checkout.md, paying-an-order.md · F-090, F-091

### Line 1667: A sale names its piece, and a finalised order's hold has no date of its own (#8: F-214, F-091, F-093)

- **11**: "A sale names its piece, a finalised order's hold has no date" · changed: holds.md, draft-delivery-and-finalising.md · 409 `order_desk.hold_ends_with_order`, draft end moves with an extension, notice only for cart and draft holds
- **09**: "A sale names its piece" · changed: serials-and-warranty.md · the line names the piece; old sales still dead end; the extend rows are not for these files
- **05, 12, 14**: "A sale names its piece, and a finalised order's hold has no date of its own" · changed: 12-buying/checkout.md, paying-an-order.md, README.md · F-091 hold under the order ends with the order

### Line 4683: Behaviour changes: the maintainer's decisions on authorization, roles and remarks (#97 · #86 · #4 F-277 · #5 F-303)

- **01, 02**: "Maintainer's decisions… (F-277)" · changed: authenticator-and-recovery.md (org-operator 403 row), administrator-access.md, README.md; 02-people/sessions-and-activity.md · operator removal of a lost second step
- **03, 04**: "maintainer's decisions on authorization, roles and remarks" · changed: remarks.md · item 3 no longer says deleting is unrecorded (audit `remark.delete` with the count); F-303 rows already right in roles.md; payment, tax, stocktake, second-factor rows not for these folders
- **10**: "Behaviour changes: the maintainer's decisions on authorization, roles and remarks" · changed: tax-classes-and-zones.md · zone create and change are 403 `tax.zones_are_the_instances` for one organisation (line 7, J1 and J2 rows, Seen 6)
- **13, 00**: "maintainer's decisions on authorization" · changed: payment-methods.md · "Restore needs `.create`" corrected to `.destroy` (route `can_destroy`)

### Line 4701: Behaviour: content model, specs, layouts, sale rules and taxonomy (round 2 of #13)

- **05, 12, 14**: "Behaviour: content model, specs, layouts, sale rules and taxonomy (round 2 of #13)" · changed: every 05-content-model file · the section's F-labels are shifted against FINDINGS.md; each finding was judged by its FINDINGS text against the code

### Line 4725: Behaviour: a bulk rehearsal and the order-number read (F-296, #126)

- **03, 04**: "A bulk rehearsal and the order-number read (F-296)" · changed: bulk-actions.md · rehearsal answers per record; `POST /checkout` not for these folders

### Line 7852: Engagement: forms, newsletter, moderation, leads' files and the language a read assumes (#15 F-087, F-191–F-193, F-220–F-223; #17 F-257)

- **03, 04**: "Engagement… the language a read assumes (F-257)" · changed: panel-shell.md · panel search covers every enabled language; other rows not for these folders
- **06**: "Engagement… the language a read assumes (F-257)" · changed: comments-and-reviews.md (F-220 review `replies`), publishing-and-scheduling.md (F-257 item) · the other rows are not for this folder
- **15**: "Engagement ... the language a read assumes" · checked, already right (own-cases.md item 2) · case form and opening default to the instance's language
- **07, 08**: "Engagement: forms, newsletter, moderation, files, language (#15, #17)" · changed: building-forms.md, newsletter.md, submissions-inbox.md, moderation-desk.md · trap 422, key 409, locked delete, mails per link, file route details; F-220/F-221/F-257 already right
- **09**: "Engagement ... the language a read assumes" (F-257 part) · changed: browsing-the-shop.md · product, variant, brand and collection pages read the instance's default language, not English

### Line 8341: Additive: a save over somebody else's is refused (#95)

- **03, 04**: "A save over somebody else's is refused (#95)" · changed: roles.md, settings.md · `version` → 409 `common.changed_since_read` on `PATCH /admin/roles/{id}`, `PUT .../capabilities` and `PATCH /admin/settings/{key}`; entries and content types not for these folders
- **06**: "a save over somebody else's is refused (#95)" · changed: finding-and-writing-entries.md, specs-and-comparison.md · 409 `common.changed_since_read` with `version` on `PATCH /admin/entries/{id}` and `PUT …/specs`
- **05, 12, 14**: "Additive: a save over somebody else's is refused" · changed: 05-content-model/content-types.md · optional `version`, 409 common.changed_since_read

### Line 8365: Jobs, settings, labels and timeline: the fixes of the jobs-and-settings lane (#3, #16)

- **03, 04**: "Jobs, settings, labels and timeline" · changed: settings.md · the F-217 keys; F-227, F-228, F-230, F-231 checked, already right (labels.md F-230 line amended for the records read)
- **11**: "Jobs, settings, labels and timeline" · changed: order-workflow.md · F-201 stale row removed; F-202 already right
- **15**: "Jobs, settings, labels and timeline" · changed: case-desk.md (F-230: `?label=` on the case list, `labels` on the case detail); GET /admin/cases/documents already right (case-documents.md item 1); other rows not for these folders
- **07, 08**: "Jobs, settings, labels and timeline (#3, #16)" · changed: broken-addresses.md, redirects.md · F-217: the 404 and redirect settings are on the settings screen; the "no setting on screen" dead end is gone (media-library.md already right)
- **09**: "Jobs, settings, labels and timeline" (F-217) · changed: serials-and-warranty.md, stock-movements.md · settings now declared, no hand-made rows
- **05, 12, 14**: "Jobs, settings, labels and timeline" · changed: 14-messaging/preferences-and-opt-out.md · marketing `consent` (F-240); the other rows are not for these folders

### Line 8383: Behaviour: memberships and their renewals (#11)

- **09**: "Behaviour: memberships and their renewals" · changed: granted-memberships.md · J1 list now carries `renewals`; usage route already told; other rows not in my files
- **13, 00**: "memberships and their renewals" · changed: memberships-and-renewal.md, membership-plans.md, membership-life.md, side-effects.md, order-and-time.md · J2 to J5 now tell the fixed behaviour

### Line 8404: Additive: what a shipping form and a stock or tax label are built from (#94)

- **10**: "Additive: what a shipping form and a stock or tax label are built from" · checked, already right · tax-rates.md J3 lists the five `treatment` values
- **10**: "Additive: what a shipping form… is built from" (descriptors) · checked, already right (J1 step 3 of methods, J1 step 1 of carriers); added that it needs `shipping.view`

### Line 8412: Behaviour: sign-in, second factor, sessions and abuse blocks, round 2 (#4)

- **01, 02**: "Sign-in… round 2" · changed: abuse-control.md, account-history.md, contact-numbers.md, identities-and-hand-off.md, passkeys.md, second-step.md, signing-in.md, authenticator-and-recovery.md; 02-people/create-and-correct-an-account.md, sessions-and-activity.md · every row applied (F-264–F-276, F-574, F-579)

### Line 8429: Behaviour: roles, organisations, labels, views and the timeline (#5, round 2)

- **03, 04**: "roles, organisations, labels, views and the timeline (#5, round 2)" · changed: bulk-actions.md, labels.md, organization-members-and-invitations.md, organizations.md, roles.md, saved-views.md, service-clients.md, storefront-keys.md, timeline.md · every row of the table told as the code does it

### Line 8450: Behaviour: imports, exports, reports, bulk and audit (#7, round 2)

- **15**: "Behaviour: imports, exports, reports, bulk and audit" · changed: export-schedules.md, exporting-a-list.md, reading-reports.md, report-annotations.md, report-schedules.md, README.md · F-564..F-573. Note: the section says the cross-org grant opens a schedule's PATCH and DELETE too; the code keeps writes own-org (`requireOwnExportScheduleToWrite`, export/schedule.service.ts:330), the journey says what the code does. The section says the stall sweep ends an import too; it cannot (new Found below)

### Line 8464: Behaviour: people, personal data and public reads, round 2 (#6)

- **01, 02**: "People, personal data and public reads, round 2" · changed: 02-people address-book.md, my-profile.md, create-and-correct-an-account.md, profile-fields.md, find-and-open-a-person.md, roles-of-a-person.md, privacy-and-retention.md, support-visits.md · every row applied; signing-in.md J2/J5/J6 now say a code or Google sign-in joins a guest's history (F-263)
- **13, 00**: "people, personal data, round 2" · changed: visitor-guest-account.md, data-copy-and-erasure.md · guest orders claimed on every proof door; collected copy stays 410

### Line 8489: Behaviour: the waitlist, the shop pages and currencies (#8, round 2)

- **09**: "Behaviour: the waitlist, the shop pages and currencies" · changed: browsing-the-shop.md, currencies-and-rates.md, price-lists.md · facets per reader, brand/collection pricing and `currency`, all price lists in order, stop-sell, default-must-be-active, create conflict, audit from/to; waitlist rows not mine
- **09**: "Behaviour: the waitlist, the shop pages and currencies" · changed: back-in-stock-waitlist.md, variants-and-units.md, stock-movements.md · retired/unpublished skipped, double press 202, unminted product joined (with its mint's side effects and the instance-repair refusals `409 inventory.no_default_location` / `422 inventory.reason_not_declared` when the product's field is not sold), POST unsubscribe; stop-sell reads `sold` on the shop's pages (F-458, stock-movements J3)

### Line 8503: Behaviour: groups, grants, stock and variants, round 2 (#8)

- **09**: "Behaviour: groups, grants, stock and variants, round 2" (groups, grants, price lists) · changed: customer-groups.md, granted-memberships.md, price-lists.md · hand-add/remove vs membership, create conflict and default index, in_use with plans, revoke as it stands, grant refusals, price list edit 404/window, audit target type and key
- **09**: "Behaviour: groups, grants, stock and variants, round 2" · changed: serials-and-warranty.md, stock-movements.md, stocktakes.md, variants-and-units.md · F-471 to F-480 told as the code does them

### Line 8523: Behaviour: assist, glossary and translation review (#3, automation lane)

- **03, 04**: "assist, glossary and translation review" · changed: assist.md, glossary-and-memory.md, translating-records.md, translation-review.md · F-313, F-314, F-319, F-320, F-333 to F-337
- **06**: "assist, glossary and translation review" · changed: translations.md, finding-and-writing-entries.md · translate start answers 400 `automation.disabled` and 422 `automation.run_exceeds_hourly_limit` (F-333, F-334); the seo and terms machine marks are cleared (F-337)

### Line 8539: Behaviour: the platform, round 2 (#3)

- **03, 04**: "the platform, round 2" · changed: dashboard.md, panel-shell.md, features.md, places.md, running-the-instance.md, probes-and-metrics.md, realtime.md, settings.md · F-315 to F-332 (those told here), F-594, F-597

### Line 8557: Additions: records the admin panel could not open or read (#129, #130, #131, #133)

- **03, 04**: "records the admin panel could not open or read (#129–#133)" · changed: labels.md · `PATCH /admin/labels/{id}` (rename, translations, audit) and `GET /admin/labels/records/...` now told in J1/J3; the list shows every label with `canApply`; J1/J2 dead ends removed; the other rows not for these folders
- **11**: "Additions: records the admin panel could not open" · changed: working-an-order.md · `customerUserId` on `GET /admin/orders/{id}`
- **15**: "Additions: records the admin panel could not open" · changed: case-documents.md (`status` query), case-desk.md (`ownerUserId`) · rest not for these folders
- **09**: "Additions: records the admin panel could not open or read" (groups/{id}, price-lists/{id}) · changed: customer-groups.md, price-lists.md · steps telling the one-record reads with their 404 keys
- **10**: "Additions: records the admin panel could not open or read" · changed: campaigns.md · `GET /admin/campaigns/{id}` behind `coupons.list`, 404 `campaign.not_found`
- **13, 00**: "records the panel could not open" · changed: payment-review.md · `orderId`, `relatedId` filters
- **05, 12, 14**: "Additions: records the admin panel could not open or read" · changed: 12-buying/return-desk.md · `currency` and `customerUserId` on claim reads

### Line 8573: Behaviour: exports, reports and the notification catalogue (#128, #134, #135, panel lane)

- **01, 02**: "Exports, reports and the notification catalogue" · checked, already right · 02-people/privacy-and-retention.md J4 matches purge-now.service.ts
- **15**: "Behaviour: exports, reports and the notification catalogue" · changed: reading-reports.md (from after to: 422 report.window_reversed), report-schedules.md (`lastRun`) · rest not for these folders
- **07, 08**: "Exports, reports, notification catalogue" · checked, already right · form-fields/{id}/forms J5 and the CSV export already told
- **05, 12, 14**: "Behaviour: exports, reports and the notification catalogue" · checked, already right · channels.md J1 already tells `/admin/notifications/providers/` with typed configFields

### Line 8589: Additive and behaviour: the panel's sign-in, retried writes and stock transfers (#127, #132)

- **01, 02**: "The panel's sign-in, retried writes…" · changed: administrator-access.md (ADMIN_APP_URL), README.md (TRUST_PROXY), authenticator-and-recovery.md (`admin.twoFactor.enabled` true for a passkey alone), second-step.md (assertion challenge spent once); step-up options already told in password-and-step-up.md J5
- **11**: "Additive and behaviour: retried writes" · changed: starting-a-draft.md, draft-lines-and-prices.md, holds.md, working-an-order.md, README.md · optional `Idempotency-Key`; `expectedState` → 409 `common.changed_since_read`
- **09**: "the panel's sign-in, retried writes and stock transfers" · checked, already right (stock-movements.md J2, J5); the reservation extend rows not for these files
- **13, 00**: "sign-in, retried writes" · changed: wallet-desk.md · `Idempotency-Key` header, 422 `wallet.idempotency_key_mismatch`

### Line 8607: Behaviour: payments, orders and wallets, round 2 (#9, #10, #11)

- **11**: "Behaviour: payments, orders and wallets, round 2" · changed: closing-and-reopening.md, order-workflow.md, starting-a-draft.md, draft-delivery-and-finalising.md, working-an-order.md, taking-the-money.md · F-509 to F-517, F-639 to F-641
- **13, 00**: "payments, orders and wallets, round 2" · changed: payment-methods.md, payment-review.md, notices-from-outside.md, top-up-products.md, wallet-desk.md, membership-plans.md · F-523, F-527 to F-536

### Line 8632: Behaviour: checkout, promotions, shipping and tax, round 2 (#12)

- **11**: "Behaviour: checkout, promotions, shipping and tax, round 2" · changed: draft-delivery-and-finalising.md · `divisionId` on the desk address (F-499); the rest not for these folders
- **10**: "Behaviour: checkout, promotions, shipping and tax, round 2" · changed: all six files · F-481 to F-483, F-485 to F-488, F-490, F-491, F-500 to F-507, F-635 as above
- **10**: "Behaviour: checkout, promotions, shipping and tax, round 2" (shipping parts) · changed: carriers.md (F-484), shipping-methods-and-offers.md (F-494, F-495, F-496, F-497), shipping-zones-and-rates.md (F-498, F-499) · the rows that told the old behaviour corrected
- **05, 12, 14**: "Behaviour: checkout, promotions, shipping and tax, round 2" · changed: 12-buying/codes-in-the-cart.md, own-orders.md, paying-an-order.md, asking-for-a-return.md, return-desk.md · F-485, F-635, F-518, F-519, F-520, F-521, F-642; shipping/tax rows not for these folders

### Line 8664: Behaviour: forms, collections, user posts, newsletter and saved items, round 2 (#15)

- **06**: "forms, collections, user posts… round 2 (#15)" · changed: reading-the-site.md · `ugc.comments.count` counts what the thread shows (F-442). The rest is not for this folder
- **07, 08**: "Forms, collections, user posts, newsletter, saved items, round 2 (#15)" · changed: answering-a-form.md, building-forms.md, submissions-inbox.md, collections.md, moderation-desk.md, my-posts-and-reactions.md, newsletter.md, searching-and-saving.md, README.md · all 21 findings

### Line 8687: Behaviour: notifications, reminders, push, chat bots and cases, round 2 (#16)

- **15**: "notifications ... cases, round 2" · changed: case-desk.md, own-cases.md, case-documents.md · F-561 note in the message, F-562 verdict before the ticket, F-563 cases.edit to open
- **05, 12, 14**: "Behaviour: notifications, reminders, push, chat bots and cases, round 2" · changed: every 14-messaging file except webhooks.md and chat-bots.md (chat-bots already right) · keys and statuses as listed in the findings above; case rows not for these folders

### Line 8715: Behaviour: media, menus, redirects, sitemap, short links and link checks, round 2 (#17)

- **07, 08**: "Media, menus, redirects, sitemap, short links, link checks, round 2 (#17)" · changed: link-checks.md, media-library.md, menu-items.md, menus.md, pictures-and-video.md, redirects.md, seo-and-sitemap.md, short-links.md, uploading-files.md, upload-policies.md · all 29 findings it names. One claim of the section is wrong: it says `media.force_deleted` is not written; `deleteMedia` writes it for a forced delete (media.service.ts:686). The journey tells the code

### Line 8739: Additive and behaviour: the panel's forms, coupon and shipping descriptors, renditions and saved views (#144, #145, #146, #147)

- **10**: "the panel's forms, coupon and shipping descriptors, renditions and saved views" (coupon parts) · changed: coupons.md · a stored rule sent back unchanged is kept (J2 row, J4); coupon-rulebooks.md rule-types and legacy row checked, already right
- **10**: "Additive and behaviour: the panel's forms, coupon and shipping descriptors…" (shipping parts) · changed: delivery-windows-and-slots.md (slot `weekdays`, `checkout.delivery_slot_not_that_day`, availability leaves out slots that do not run that weekday; "slots know no weekday" corrected), carriers.md (`configFields` in descriptors; the `settings` allow-list refusals at `settings.<name>`), shipping-methods-and-offers.md (rule fields `currency`, `list`, `lists`, `collections` are entry ids) · `GET /shipping/delivery-window` is not told in these files
- **05, 12, 14**: "Additive and behaviour: the panel's forms, coupon and shipping descriptors..." · changed: 14-messaging/channels.md · null clears an optional non-secret field (it was marked _unverified_); coupon and shipping rows not for these folders

### Line 8761: Behaviour: entries, blocks, layouts, albums, user posts, prices and reads, round 2 (#14)

- **06**: "entries, blocks, layouts… round 2 (#14)" · changed: every file of the folder · all of F-372 to F-403 and F-613 are now told as today. The section says `PUT …/schedule` but the route is `PATCH`; the journey keeps `PATCH`, and this is filed as a Found
- **07, 08**: "Entries, blocks, … user posts, round 2 (#14)" · changed: my-posts-and-reactions.md · F-375 withdrawal refreshes the page (the rest is 06-editorial)

### Line 8782: Documentation: the published description of `isRequired` (#18, stale documents)

- **05, 12, 14**: "Documentation: the published description of `isRequired`" · changed: 12-buying/terms-documents.md · F-208 marked deliberate with the description cited

### Line 8788: Panel: channel limits, variable labels, `tel:` in email, the editor upload (#155)

- **07, 08**: "Panel: channel limits, …, the editor upload (#155)" · changed: uploading-files.md · J2 says the editor upload is J1's with a smaller answer, and that a saved text naming `/media/<id>` is a usage (it was _unverified_)
- **05, 12, 14**: "Panel: channel limits, variable labels, `tel:` in email, the editor upload" · changed: 14-messaging/templates.md, events-and-routing.md · variableInfo, tel: kept, limits served; channels.md already told `limits`

### Line 8798: Behaviour: an order records the version of the terms it was placed under (#12, F-522)

- **05, 12, 14**: "Behaviour: an order records the version of the terms it was placed under" · changed: 12-buying/checkout.md, terms-documents.md, own-orders.md, README.md · agreedTerms, acceptance written by the checkout

### Line 8807: The panel's owed items: form audit rows, tax class lifecycle, a subscriber read and named schemas (#20)

- **07, 08**: "Panel's owed items (#20)" · changed: building-forms.md · audit actions `form.create/update/publish/delete`, `form_field.create/update/delete` with actor; subscriber read J5 already right
- **10**: "The panel's owed items: ... tax class lifecycle" (tax classes) · checked, already right · tax-classes-and-zones.md J2 and J4 already tell `isActive`, retire, delete and its refusals

### Line 8819: Payments: Iranian gateways, their descriptors and the POST return (#157)

- **13, 00**: "gateways, descriptors, POST return" · changed: payment-methods.md (providers' fields; unconfigured methods not listed), paying-for-a-record.md (redirect hop, POST return, other provider's reference), bank-gateways.md · checked
- **05, 12, 14**: "Payments: ... gateways, their descriptors and the POST return" · changed: 12-buying/checkout.md (J4) · methods missing a required credential are not listed; the return routes (GET/POST /payments/return/{providerKey}) are not told in these folders

### Line 8831: Payments: Vandar, Aqayepardakht, BitPay and NextPay (#157)

- **13**: checked against bank-gateways.md · already right (the unit refusal before the gateway; no refund)

### Line 8837: Payments: Mellat, Sadad and Parsian (#157)

- **13, 00**: "three banks" · changed: bank-gateways.md · 502 also for a code not known to be final

### Line 8844: Payments: Pasargad, Iran Kish and Asan Pardakht (#157)

- **13, 00**: "three more banks" · changed: bank-gateways.md · the one bank's `service_url` setting; attempt id in the return address already told

### Line 8852: Behaviour and additive: storage locations, part 1 (#158, D-010)

- **03, 04**: "storage locations, part 1" · changed: probes-and-metrics.md · `/health/ready` carries `storage` (reported, not deciding) and is exempt from the rate limiter; other rows not for these folders
- **07, 08**: "Storage locations, part 1 (#158)" · changed: uploading-files.md, upload-policies.md, media-library.md (and 08: answering-a-form.md) · where uploads go, 409 `media.private_on_public_location` on upload and confirm, the policy check on the location a file would really go to (`local` and `s3` allowed), a twin in another location no longer keeps the bytes, the daily orphan purge

### Line 8864: Additive: storage locations, part 2 — the panel (#158, D-010)

- **07, 08**: "Storage locations, part 2: the panel (#158)" · checked, already right · told in storage-locations.md; upload-policies.md already pointed at it

### Line 8875: Additive: storage locations, part 3 — signed links to private files (#158, D-010)

- **07, 08**: "Storage locations, part 3: signed links (#158)" · changed: media-library.md, pictures-and-video.md · links to private-files.md from the private-file rows; the rest is told in private-files.md
- **13, 00**: "signed links to private files" · changed: side-effects.md (minted / opened / receipt opened rows), order-and-time.md (link lifetime), payment-review.md (`payment_receipt.opened`)

### Line 8885: Additive: storage locations, part 4 — migrations, the fallback and the mirror (#158, D-010)

- **07, 08**: "Storage locations, part 4: migrations, fallback, mirror (#158)" · changed: pictures-and-video.md (409 `media.asset_moving`, fallback read), upload-policies.md (a move during a rebuild), uploading-files.md (mirror) · migrations are told in moving-files-between-locations.md

### Line 8902: Additive: what the panel found missing after #151 (#172)

- **11**: "Additive: what the panel found missing after #151" · changed: editing-a-placed-order.md, refunds.md, working-an-order.md, draft-lines-and-prices.md, holds.md · `Idempotency-Key` on line add, refund, status move; `If-Match` missing is 400 `validation.failed` on a draft write, 422 `order_desk.version_required` on convert
- **09**: "what the panel found missing after #172" (inventory locations) · checked, already right (stock-movements.md J5)
- **10**: "Additive: what the panel found missing after #151" (PATCH carrier settings) · changed: carriers.md J2 · a key the carrier already held is accepted and dropped; a new undeclared key is still 422
- **05, 12, 14**: "Additive: what the panel found missing after #151" · changed: 12-buying/return-desk.md · optional Idempotency-Key on claim decide and transition; channels.md already told `scopesSecret`

## Findings

The state of every finding of `docs/journeys/FINDINGS.md` in the code today, as each folder that tells it found it.
FIXED: the code no longer does it; the journey says `**Fixed (F-nnn):**`. PARTLY: what is left is said. OPEN: still true,
`**Found (F-nnn):**`. DELIBERATE: a recorded decision keeps it.

- F-001 · FIXED · abuse-control.md (J2 Result, the "action other than `*`" row) · src/plugins/abuse-gate.ts:buildAbuseGate actionBlocked
- F-002 · FIXED · already right · src/plugins/abuse-gate.ts:provesSession jwt.verify
- F-003 · FIXED · signing-in.md (J4 Order and time), second-step.md (J3 step 3, Order and time) · src/services/auth/password-login.ts record(false,"risk_challenged")
- F-004 · FIXED · administrator-access.md (J2 steps, Result, mistyped-email row, a superseding row, What else changes) · src/services/auth/admin-auth.service.ts:changeAdminCredentials → requestEmailChange
- F-005 · FIXED · administrator-access.md (wrong-password row, a locked row) · admin-auth.service.ts:assertCurrentPassword proofFor
- F-006 · FIXED · authenticator-and-recovery.md (Who, J1 row, J2 step 1 and rows) · src/services/security/factor-change.ts:assertFactorChangeProven
- F-007 · FIXED · authenticator-and-recovery.md (Who, J3 lock row, What else changes), password-and-step-up.md (J1 lock row) · two-factor.service.ts:assertSecondFactor, step-up.service.ts:performStepUp, proof-lockout.ts
- F-008 · FIXED · authenticator-and-recovery.md (J4 Result, the passkeys rows) · two-factor.service.ts:disableTwoFactor keepRecoveryCodes
- F-009 · FIXED · passkeys.md (Who, J1/J2 rows, both What else changes) · webauthn.service.ts:beginWebAuthnRegistration, deleteWebAuthnCredential, announcePasskeyChange
- F-010 · FIXED · identities-and-hand-off.md (support-visit row is 403), sessions.md (item 7), 01-access/README.md (support-visit rule); 02-people/support-visits.md · src/plugins/impersonation-denylist.ts:74 DENIED_PREFIXES
- F-011 · FIXED · README.md (rule names Bearer) · impersonation-denylist.ts:208
- F-012 · FIXED · already right · src/controllers/auth/admin-auth.controller.ts:110 presentedStepUp
- F-013 · FIXED · sessions.md (J1 split row, J4 ended-device row), README.md (session states) · src/services/auth/token.service.ts:159-165
- F-014 · FIXED · sessions.md (J1 two-tabs row, Order and time, J5 row) · token.service.ts:216 claimRefreshToken
- F-015 · FIXED · already right · src/plugins/auth.plugin.ts authenticateOptional (sessionIsLive, assertImpersonationStillLive outside catch)
- F-015 · FIXED (already marked; checked) · cart.md (item 11 adds the ended-session case) · src/plugins/auth.plugin.ts authenticateOptional
- F-016 · FIXED · sessions.md (J1 disabled row), README.md · token.service.ts:205-209
- F-017 · FIXED · signing-in.md (J4 Order and time, has-second-step row) · password-login.ts expiry and assessSignIn before the second-step return
- F-018 · FIXED · signing-in.md (J4 lockout row), second-step.md (J1 lockout row), administrator-access.md (J1, J2, J4 lock rows), authenticator-and-recovery.md (J3), password-and-step-up.md (J1, J3): "wait without trying" advice removed · src/repositories/security/login-attempt.repository.ts:87 NOT_COUNTED_BY_LOCKOUT
- F-019 · FIXED · signing-in.md (J5 closed-registration row) · src/services/auth/google-auth.service.ts:141
- F-020 · FIXED · signing-in.md (J2 What else changes), account-history.md (J1 step 1 and code row), abuse-control.md (J1 code row) · src/services/auth/auth.service.ts:195 recordOtp
- F-021 · FIXED · signing-in.md (Who, J5 row) · src/services/settings/auth-settings.ts:286 assertMethodEnabled
- F-022 · FIXED · signing-in.md (J5 What else changes) · login-attempt.repository.ts NOT_COUNTED_BY_LOCKOUT, NOT_A_WRONG_ANSWER
- F-023 · FIXED · signing-in.md (J2 Order and time) · src/services/auth/otp.service.ts:188 tryOtpCode
- F-024 · FIXED · administrator-access.md (item 4 names the file) · src/services/security/two-factor-login.service.ts:369
- F-025 · FIXED · 02-people/roles-of-a-person.md · admin-user.service.ts:changeUserRoleForAdmin assertOutranksEveryRoleOf
- F-026 · PARTLY · 02-people/roles-of-a-person.md · role-admin.service.ts:setUserRoles assertMayGrant · left: a membership role change and an invitation's role compare level only (audit)
- F-027 · FIXED · 02-people/roles-of-a-person.md · role-admin.service.ts:setUserRoles user.not_found
- F-028 · FIXED · organization-members-and-invitations.md (J4 rows; Fixed line already right) · membership-admin.service.ts:213 `assertMayActOnMember`, called at :278, :281, :371
- F-029 · PARTLY · organization-members-and-invitations.md · membership-admin.service.ts:149 `countOrganizationAdmins` now uses `liveGrantFilter` (expired left out); a membership with an end date still to come still counts, so the organisation can still run out of administrators by the clock
- F-030 · FIXED · organization-members-and-invitations.md (J3 row, J3 order and time) · invitation.service.ts `acceptInvitation` (one transaction, 410 `organization.invitation_membership_suspended`)
- F-031 · FIXED · organizations.md (J1 row, J1 order and time) · organization-admin.service.ts:131 transaction
- F-032 · FIXED · organizations.md (who, J2, J3, item 2) · organizations.routes.ts PATCH handler `assertPlatformAdmin` → 403 `organization.platform_admin_required`
- F-033 · FIXED · roles.md (J5 rows and result; old item 2 replaced by a new Found, below) · role-admin.service.ts `deleteRoleForAdmin` (move inside `administratorFloorTransaction`, end dates kept, lapsed not moved)
- F-034 · FIXED · remarks.md (J2 rows) · mentions.ts:101 (active, undeleted ADMIN), :140 `canRead` via `organizationOfTarget`
- F-035 · FIXED · change-history.md (J2 rows) · restore.service.ts → settings.service.ts `restoreSettingForAdmin` → `updateSettingForAdmin`
- F-036 · FIXED · change-history.md (J2 rows) · restore.service.ts (`history.value_truncated`, `history.creation_not_restorable`)
- F-037 · FIXED · change-history.md (who) · history/visibility.ts `visibleTargetIds`, used at history.service.ts:61 and history-search.ts:191
- F-038 · FIXED · change-history.md (who table, J2 row) · registry.ts:238 `withheldFor`; restore.service.ts refuses a secret's value 409 `history.values_not_recorded`
- F-039 · FIXED · change-history.md (J2 "what else changes": was "No audit row"); audit-log.md, organizations.md, organization-members-and-invitations.md already right · admin-history.controller.ts:62 `HistoryRestore`; organizations.routes.ts:213/275/314/390-399/429/493/530; me-organizations.routes.ts:104
- F-040 · FIXED (this folder's part: deciding a refund attempt) · already right (refunds.md) · src/controllers/order/admin-refund-attempt.controller.ts:postResolveRefundAttempt writes `refund_attempt.resolve` with outcome, amount, reason. Case documents, imports and wallet adjustments are told in other folders and were not checked here.
- F-040 · FIXED · imports.md, case-documents.md (file path added to the Fixed items) · src/controllers/import/import.controller.ts:applyImportJob writes `import.apply`; src/controllers/case/admin-case.controller.ts:127 writes `case_document.reviewed`; upload and preview write none
- F-040 · FIXED (wallet part; the rest belongs to other folders) · already right (wallet-desk) · src/services/wallet/wallet.service.ts:361-363 (reason, entryId in the audit)
- F-041 · FIXED · building-forms.md (item 1 numbered, J1 row 403, translation 403) · form-admin.service.ts `assertSpeaksForTheInstance` in createField/editField/removeField
- F-041 · FIXED · building-forms.md (item 1 numbered, J1 row 403, translation 403) · form-admin.service.ts `assertSpeaksForTheInstance` in createField/editField/removeField
- F-041 · FIXED (already marked; checked) · README.md, layout-templates.md, sale-rules.md, spec-forms.md, spec-groups-and-keys.md, taxonomies.md, terms.md (preconditions and refusal rows still said "not asked") · assertSpeaksForTheInstance in taxonomy-admin, term-admin, spec-admin, layout-template, sale-rules/admin services
- F-042 · FIXED (already marked; checked) · content-types.md (J5 steps and rows) · content-type-admin.service.ts:editContentTypeDef 422 content.sale_rules_have_their_own_endpoint
- F-043 · PARTLY · sale-rules.md · admin.service.ts:saveSaleRulesForAdmin adds the `enabled` change (audit + alert); previewSaleRulesForAdmin still ignores `enabled`
- F-044 · FIXED · settings.md · settings.service.ts:createSettingForAdmin (asks the declared group's capability, then 422 `settings.key_belongs_to_its_group`)
- F-045 · FIXED · settings.md, translating-records.md · kernel.translatables.ts:59 `allows: canAccessGroup`; admin-translate.service.ts:107
- F-046 · FIXED · translation-review.md · translation-review.service.ts `whereFor(viewer)` at :83 and :153
- F-046 · FIXED · translations.md (J1 text: hidden sisters are no longer listed and their locale is not offered as missing) · entry-translation.service.ts:354 and entry-coverage.service.ts:114 use `maySeeSister`
- F-047 · FIXED · already right · entry-admin.service.ts:314 (walks parents as the caller)
- F-048 · FIXED · versions-trash-and-restore.md (item 1, J1 step 2) · entry-version.service.ts:121 (`withheldFieldsForViewer` + `redactEntryData`)
- F-049 · FIXED · already right · entry-duplicate.service.ts:215-218
- F-050 · FIXED · already right · entry-admin.service.ts:128-133
- F-051 · FIXED · blocks.md (J1 row), versions-trash-and-restore.md (item 2, J1 row) · entry-block-admin.service.ts:185,250; entry-admin.service.ts rollback `validateData(..., existing.organizationId)`
- F-052 · FIXED · already right · entry-layout.repository.ts:386
- F-053 · FIXED · 02-people/my-home.md · me-dashboard.service.ts:publishedEntriesOfType
- F-054 · FIXED · reading-the-site.md (item 7, reads table), comments-and-reviews.md (Who), specs-and-comparison.md (J2/J3) · every listed surface resolves its entry through `findReadableEntry` with reader and storefront: spec-read:341, spec-compare:91, content-breadcrumb:92, case-config:181, content-reverse:57, entry-reaction:60, ugc-read, album-download:151. The reverse-list rows are a separate point, filed as a new un-numbered Found (below)
- F-055 · FIXED · searching-and-saving.md (J3 steps and rows) · saved-article.repository.ts `readableSavedSql`; me-dashboard.service.ts:121
- F-055 · FIXED · searching-and-saving.md (J3 steps and rows) · saved-article.repository.ts `readableSavedSql`; me-dashboard.service.ts:121
- F-056 · FIXED · answering-a-form.md (Who) · form.repository.ts `findPublicForm(slug, storefront)`; form-submission.service.ts:138,178
- F-056 · FIXED · answering-a-form.md (Who) · form.repository.ts `findPublicForm(slug, storefront)`; form-submission.service.ts:138,178
- F-057 · FIXED · comments-and-reviews.md (J1 Order and time) · ugc.controller.ts:121 `setReaderCacheControl`
- F-057 · FIXED · browsing-the-shop.md · src/routes/catalog/catalog.routes.ts + catalog-collections.routes.ts onSend → `setReaderCacheControl` (src/utils/vary.ts): signed-in `private, max-age=0, no-store`, `Vary: Cookie, Authorization`
- F-058 · FIXED · searching-and-saving.md (item 1) · search.service.ts:26-32 `escapeHtml` then sentinels → `<mark>`
- F-058 · FIXED · searching-and-saving.md (item 1) · search.service.ts:26-32 `escapeHtml` then sentinels → `<mark>`
- F-059 · FIXED · answering-a-form.md (item 4, J1 step 5, row, map) · form-submission.service.ts:297 `ackRecipient` (signed-in verified email only)
- F-059 · FIXED · answering-a-form.md (item 4, J1 step 5, row, map) · form-submission.service.ts:297 `ackRecipient` (signed-in verified email only)
- F-060 · FIXED · newsletter.md (map, J1 row and What else changes) · newsletter.service.ts `armResubscribeConfirmation` branch
- F-060 · FIXED · newsletter.md (map, J1 row and What else changes) · newsletter.service.ts `armResubscribeConfirmation` branch
- F-061 · FIXED · newsletter.md (Who, item 5) · admin-newsletter.routes.ts:23-26; legacy-aliases.ts:210 (`newsletter:view`)
- F-061 · FIXED · newsletter.md (Who, item 5) · admin-newsletter.routes.ts:23-26; legacy-aliases.ts:210 (`newsletter:view`)
- F-062 · FIXED (already marked; checked) · preferences-and-opt-out.md (the two stale cadence/enabled rows corrected) · notification-preferences.service.ts updateNotificationPreferences keeps the stored row
- F-063 · FIXED (already marked; checked) · preferences-and-opt-out.md (tracking row corrected) · tracking/rewrite.ts isTrackable spares /notifications/opt-out/
- F-064 · FIXED (already marked; checked) · push-devices.md (another-account row: passes once the session ended) · auth.service.ts deletePushSubscriptionsForSession; inbox.service.ts:158 sessionEnded
- F-065 · FIXED (already marked; checked) · own-orders.md (step 1, item 2 path) · src/models/order/customer-order.fields.ts
- F-066 · OPEN · 02-people/profile-fields.md (F-number added, line :91) · src/services/account/profile.service.ts:91
- F-067 · PARTLY · 02-people/public-profile.md · public-profile.repository.ts:findPublicProfileByHandle · left: an entry's threads and reviews serve a deactivated account's posts (audit)
- F-068 · PARTLY · 02-people/create-and-correct-an-account.md · now mailed (`account.phone_changed_by_support`), audited `user.phone_change` {from,to}, 429 after six in an hour; left: takes effect at once with no code, and not in the activity feed (admin-user.service.ts:updateUserForAdmin, activity-feed.service.ts)
- F-069 · PARTLY · already right · user.repository.ts:964 clears phoneVerifiedAt · left: the customer import writes a new phone and keeps phoneVerifiedAt (audit)
- F-070 · FIXED · 02-people/my-profile.md · profile.service.ts:updateProfile StepUpRequiredError
- F-071 · FIXED · 02-people/privacy-and-retention.md · data-export.service.ts:runDataExport, sweepAbandonedExports
- F-072 · FIXED · already right (item verified) · src/services/inventory/warranty.service.ts:registerWarranty :170-182; the J3 refusal row now names the e-mail mismatch
- F-073 · FIXED · serials-and-warranty.md · src/services/inventory/verification.ts:lookupSerialForAdmin (acting org's piece or 409 `inventory.serial_in_several_organizations`; cost only with `inventory_cost.view`, src/routes/admin/inventory.routes.ts)
- F-074 · FIXED · already right · ugc-admin.service.ts:339 (409 `ugc.author_kept_private`)
- F-074 · FIXED · already right · ugc-admin.service.ts:339 (409 `ugc.author_kept_private`)
- F-075 · FIXED · imports.md (preview and apply tables: a lost right is `404 transfer.unknown_definition`, at apply before the token is claimed; folder README rule corrected) · import.controller.ts:runnableImporter, called by importerForJob and applyImportJob
- F-076 · FIXED · imports.md (importer table, What else changes), README.md · definitions/customers.import.ts readOnly includes `status`
- F-077 · FIXED · imports.md (importer table, What else changes), README.md · definitions/entries.import.ts readOnly `status`, `publishedAt`; a created entry is a draft
- F-078 · FIXED · imports.md (What else changes; new rows `400 transfer.import.file.purged`) · src/services/import/retention.ts:purgeExpiredImportInputs, run by the transfer-run worker's sweep; import.service.ts:readImportInput
- F-079 · FIXED · imports.md (map: FAILED/READY no longer go back to PREVIEWED; new row `409 transfer.import.preview.not_previewable`) · preview.ts:320 PREVIEWABLE = QUEUED, PREVIEWED; recordPreview WHERE
- F-080 · PARTLY · reading-reports.md · CSV metered (report.controller.ts:REPORT_CSV_LIMIT, `429 report.csv_too_often`); fixed reason `RUN_ENDPOINT_REASON` kept on purpose (code comment and api-versioning "Kept on purpose")
- F-081 · FIXED · report-schedules.md (prerequisites, J1 table row now 400, J2 steps) · reports/schedule.service.ts:grantsInOrganization at save (:245) and firing (:629, :657)
- F-082 · FIXED · report-schedules.md (The band paragraph) · schedule.service.ts:evaluateAndAlert → reachesCreatorsFigure
- F-083 · FIXED · bulk-actions.md (J2 row, item 2) · bulk.service.ts:45 `settleItem` ("Something went wrong.", `INTERNAL_SERVER_ERROR`)
- F-084 · FIXED · starting-a-draft.md, draft-lines-and-prices.md, holds.md · src/services/order/order-desk.service.ts:resolveDraftLines (296-301), 422 `order_desk.piece_not_sellable` without `order_desk.unpublished.create`
- F-085 · FIXED · comments-and-reviews.md (Who, J5 rows) · ugc-attachment.service.ts:35-39; ugc-content.routes.ts:116 (20 per 10 minutes)
- F-086 · FIXED · newsletter.md (J1 What else changes) · newsletter.service.ts `confirm` → `setMarketingConsent`
- F-086 · FIXED · newsletter.md (J1 What else changes) · newsletter.service.ts `confirm` → `setMarketingConsent`
- F-087 · FIXED · newsletter.md (J1, J2 What else changes) · newsletter-subscriber.repository.ts `keepOrBackfillUnsubscribeToken`, `upsertSubscribedForUser`
- F-087 · FIXED · newsletter.md (J1, J2 What else changes) · newsletter-subscriber.repository.ts `keepOrBackfillUnsubscribeToken`, `upsertSubscribedForUser`
- F-088 · DELIBERATE · data-copy-and-erasure.md · src/modules/commerce/models.ts:445-460 (`erase: "retain"`, owner-confirmed 2026-08-26; the comment now says the order keeps its own contact snapshot)
- F-089 · FIXED · data-copy-and-erasure.md, visitor-guest-account.md, paid-online.md · src/services/privacy/export-records.ts:48-53, src/services/checkout/order-access.ts:108-111 (`emailVerifiedAt`)
- F-090 · PARTLY · starting-a-draft.md (already right), holds.md, draft-delivery-and-finalising.md, editing-a-placed-order.md · effects.ts `effect.mark_pieces_sold`/`release_reservations`/`return_stock` act on the order's own holds; left: finalising does not ask whether the draft still holds its pieces (order-desk.service.ts:compositionInputFor 715-731); a line added to a placed order is sold after the line's transaction (order-edit.service.ts:419-435), and `cancel_unpaid`'s `effect.release_reservations` ends only ACTIVE holds (default-workflow.ts:320-331, reservation.repository.ts:releaseOrderReservations 852-877), so that sold piece stays sold for ever; convert takes any active hold (convertHoldToDraft)
- F-090 · FIXED (already marked; checked) · paying-an-order.md (row "piece taken") · workflow/effects.ts sellPieceToOrder, stock_unavailable_at_sale
- F-091 · FIXED · draft-delivery-and-finalising.md, holds.md, starting-a-draft.md · reservation.repository.ts:releaseExpiredReservations (orderId: null), reservation-admin.service.ts:extendHold (`order_desk.hold_ends_with_order`, draft end moves), `HOLDS_WITH_THEIR_OWN_END`
- F-091 · FIXED (already marked; checked) · checkout.md (Result, Order and time), README.md (hold row) · reservation.repository.ts release sweep `orderId: null`
- F-092 · FIXED · starting-a-draft.md, draft-lines-and-prices.md, holds.md · reservation.repository.ts:reserveManyForOrder → holdCounted/countedAllows (held + quantity against the count), sellPieceToOrder → sellCounted
- F-092 · FIXED · stock-movements.md (map, item wording) · reservation.repository.ts:sellCounted/returnCounted/settleCountedUnit
- F-093 · FIXED · serials-and-warranty.md · src/repositories/cart/reservation.repository.ts:returnOrderPiece/restockUnit (the order's consumed hold names the piece); only pre-record sales fall back to the last-changed piece
- F-094 · FIXED · stocktakes.md (item wording) · src/services/inventory/stocktake.service.ts:openStocktake :122-141, movedUntilTheCount :405-424
- F-095 · FIXED (already marked; checked) · return-desk.md (What else changes) · claim/effects.ts effect.restock_accepted
- F-096 · FIXED (already marked; checked) · return-desk.md (rows "pressed twice", "transaction failed") · claim/effects.ts refund:claim:<id>, refund-claim.ts attempt_in_flight
- F-097 · FIXED (already marked; checked) · return-desk.md (J4 step 2, row) · claim/effects.ts claimRefundSplit
- F-098 · FIXED · return-desk.md · claim/effects.ts refundedMinor = card allocation + wallet share, 0 otherwise
- F-099 · PARTLY · refunds.md · refund-claim.ts:claimOrderRefund 257-263 refuses while an `ERROR` attempt is open; a `PENDING` attempt (dead process) is not counted and nothing else in claimOrderRefund handles it without a key, see new Found
- F-100 · FIXED · already right · refund-claim.ts:answerAttempt
- F-101 · FIXED · already right · effects.ts `guard.payment_settled`, `effect.mark_refunded_if_paid`
- F-102 · FIXED (already marked; checked) · already right · order-payable-kind.ts writes the paid attempt's providerKey/providerRef
- F-103 · FIXED · notices-from-outside.md (J1 row), paid-online.md · src/services/checkout/stripe-webhook.service.ts onChargeRefunded:136-151
- F-104 · FIXED (already marked; checked) · own-orders.md (deposit/receipt rows), paying-an-order.md (map, J3 result and rows) · workflow/effects.ts guard.payment_unsettled
- F-105 · FIXED (already marked; checked) · paying-an-order.md (map, rows "another method", "operator refuses") · offline-payment.service.ts idempotencyKey with method and closed count
- F-106 · FIXED (already marked; checked) · paying-an-order.md (deposit row) · payment.service.ts owedNow
- F-107 · FIXED · taking-the-money.md · order-payment-record.service.ts:recordOrderPayment (random key, `order_payment.key_reused`)
- F-108 · FIXED · taking-the-money.md · recordOrderPayment (`order_payment.order_closed`/`order_draft`/`order_ended`)
- F-109 · PARTLY · taking-the-money.md · recordOrderPayment: a replay with the client's key drives `driveOrderToPaid`; without a key the key is random (order-payment-record.service.ts:132), the money already counts in `paidCents`, so a retry is 409 `checkout.order_not_payable` and the order stays unpaid
- F-110 · FIXED · taking-the-money.md · payment-link.service.ts:mintPaymentLink 106-111, resolvePaymentLink 239-241
- F-111 · FIXED · taking-the-money.md · order-payment-record.service.ts:assertPaymentDateInWindow
- F-112 · FIXED · already right · coupon-release.service.ts:158, recordOrderPayment closedAt check
- F-113 · FIXED · already right · coupon-release.service.ts (every code, invoice check, rewriteOrderMoney)
- F-114 · FIXED · already right · order-edit.service.ts:addLineToOrder/removeLineFromOrder → rewriteOrderMoney
- F-115 · FIXED · already right · order-edit.service.ts:orderEditPolicy (isEntry → `order_desk.edit_draft`)
- F-116 · FIXED · already right · order-desk.service.ts:finaliseDraftOrder (unitPriceCents from cataloguePrice)
- F-117 · FIXED · already right · finaliseDraftOrder (`order_desk.coupon_lost`)
- F-118 · FIXED · draft-delivery-and-finalising.md (place added) · order-admin.service.ts:assertNotFinalisedByHand
- F-119 · FIXED · already right · order-desk.service.ts:changeDraft/claimDraftVersion
- F-120 · FIXED · already right · order-desk.service.ts:setOrderAdjustment 1936-1937 (`order_desk.adjustment_one_of`)
- F-121 · FIXED · already right · `manualDiscountRequestedCents` in DraftState
- F-122 · FIXED · already right · changeDraft computes before the transaction
- F-123 · FIXED · editing-a-placed-order.md (400 key) · order.schemas.ts:correctOrderAddressBodySchema
- F-124 · FIXED · holds.md · reservation-admin.service.ts:extendHold updateMany where ACTIVE
- F-125 · FIXED · already right · order-composition.ts:327-337
- F-126 · FIXED (already marked; checked) · asking-for-a-return.md (rows rewritten) · claim.service.ts quantity counting, claim.quantity_exceeds_unclaimed
- F-127 · FIXED (already marked; checked) · asking-for-a-return.md (row split) · claim.service.ts:claimEligibility claim.order_not_paid / claim.not_eligible
- F-128 · FIXED (already marked; checked) · cart.md (J3 "Can it be taken back" corrected) · cart.service.ts releaseCartHolds on line removal
- F-129 · FIXED (already marked; checked) · already right · cart.repository.ts merge by size
- F-130 · FIXED (already marked; checked) · cart.md (J2 row on own paid order) · basket emptied by the payment
- F-131 · FIXED (already marked; checked) · already right · checkout.service.ts walletHoldIsOurs / releaseUnlessKept
- F-132 · FIXED (already marked; checked) · already right · cart.repository.ts merge keeps rulebookVersionId
- F-133 · FIXED (already marked; checked) · downloads.md (guest row, preconditions, What else changes) · src/services/order/order-downloads.service.ts:mailGuestDownloads
- F-134 · FIXED (already marked; checked) · downloads.md (map, step 1, row), README.md · download-library.service.ts:132 downloads.window_closed
- F-135 · FIXED (already marked; checked) · invoices.md (map), paying-an-order.md (row) · workflow/effects.ts invoice_not_issued + order.invoice_not_issued.ops
- F-136 · FIXED · draft-delivery-and-finalising.md (J2 row still said the fee stays) · order-composition.ts:455, order-desk.service.ts:810, 1473
- F-136 · FIXED · coupons.md (J4 step 1 reconciled: says fixed, cites F-136 once as fixed; Seen 1 already right) · src/services/checkout/checkout.service.ts:234, src/services/order/order-composition.ts:455, order-desk.service.ts:810
- F-137 · FIXED · coupons.md (J4 "If, and else" now says a stored rule sent back unchanged is kept; Seen 2 already right) · src/services/coupon/rules/effects.ts:185-203 (`validate`), src/services/coupon/registry.ts:validateCouponRules
- F-138 · FIXED · coupon-rulebooks.md (J2 example gets `quantity`, row "quantities" corrected); coupons.md already right · src/services/coupon/rules/gates.ts:43 (MIN_ITEMS), rules/effects.ts:172 (BUY_X_GET_Y), models/coupon/rulebook.schemas.ts:159
- F-139 · FIXED · campaigns.md (line 8 said the feature does not govern prices; Seen 1 already right) · src/services/catalog/price.service.ts:96
- F-140 · FIXED · carriers.md (Seen 1, J4 steps 1–2 and If-and-else), shipping-methods-and-offers.md (Seen 4: "offer's `key`" corrected to `methodKey`) · src/services/order/order-composition.ts: the order picks the offer by `selection.methodKey`, and several services with no key throw 422 `checkout.shipping_service_required`
- F-140 · FIXED (already marked; checked) · already right · checkout.md row 422 checkout.shipping_service_required
- F-141 · FIXED · shipping-methods-and-offers.md (Seen 1 given its source; J4 category row) · order-composition.ts: `findOutgoingReferences` fills `collectionIds`
- F-142 · FIXED · shipping-methods-and-offers.md (Seen 2 given its source; J1 row "tier list with a last bound" corrected) · src/services/shipping/rules/rates.ts `tierFor` returns `tiers.at(-1)`
- F-143 · FIXED · shipping-methods-and-offers.md (Seen 3; map "cut to the smallest maxOffers" corrected), carriers.md J4 · src/services/shipping/shipping.service.ts `resolveShippingOffers`: each method has its own `listed` counter
- F-144 · FIXED · coupon-rulebooks.md (line 9 and the J3 dead-end row corrected; new row: deleted view is 404) · src/services/coupon/rulebook-admin.service.ts:freezeAudience (no owner check at publish), assertOwnView (owner check at draft)
- F-145 · FIXED · 02-people/tax-profile.md · customer-tax.service.ts:saveCustomerTaxProfile
- F-145 · FIXED · customer-tax-and-vat-ids.md (map edge and two J1 rows corrected; Seen 2 already right) · src/services/commerce/tax/customer-tax.service.ts:184-191
- F-146 · FIXED · already right · customer-tax.service.ts vatIdConfirmationNote
- F-146 · FIXED · already right · src/services/commerce/tax/customer-tax.service.ts:238, 266
- F-147 · FIXED · delivery-windows-and-slots.md (Seen 4 given its source and the lock; map "the booking is gone" corrected), shipping-methods-and-offers.md J3 step 1 (the bare "(F-147)" now points to the Fixed item; it was never written as open) · src/repositories/shipping/slot.repository.ts `deleteSlotUnlessBooked`, `deleteMethodUnlessBooked` (FOR UPDATE, count BOOKED from today)
- F-148 · PARTLY · browsing-the-shop.md, price-lists.md (both had "Fixed"; corrected) · variant's/product's own base-currency price is converted (price-resolver.ts `resolveBeforeCampaigns` step 3); the list half is unreachable: `buildPriceContext` (src/services/catalog/price.service.ts:89-91) finds only lists in the asked currency via `findApplicablePriceLists` (customer-group.repository.ts:221), and `assertPriceListHoldsCurrency` (price-validation.ts) keeps a list's prices in its own currency, so a base-currency list price is never found when another currency is asked. Unit test campaign.test.ts injects `priceListId` directly. Read in the code; not run
- F-149 · FIXED · currencies-and-rates.md (claim verified; J3 row widened) · currency-admin.service.ts `storableRate`
- F-150 · FIXED (cascade DELIBERATE, now warned) · price-lists.md (J2 steps/rows) · customer-group-admin.service.ts `deletePriceListForAdmin` → 409 `price_list.has_prices` unless `force=true`
- F-151 · FIXED · membership-plans.md (J1 row) · src/services/membership/grant.service.ts:238, :271
- F-152 · FIXED · membership-plans.md (J1 row) · src/services/membership/trial.service.ts recordTrial (ON CONFLICT DO NOTHING)
- F-153 · FIXED · membership-plans.md, memberships-and-renewal.md (J1 row 54, J5), membership-life.md, paid-online.md · src/services/membership/purchasable.service.ts:39-66
- F-154 · FIXED · memberships-and-renewal.md (J2, J3, J5), membership-life.md · src/services/membership/subscription.service.ts attachMandate; mandate.service.ts replaceMandate still revokes and stops renewal on the old card, so the journey now says: hang the new card with `/card`
- F-155 · FIXED · memberships-and-renewal.md (J5 rows), membership-life.md, order-and-time.md · already-marked item checked against api-versioning 8383 and renewal.service.ts
- F-156 · FIXED · memberships-and-renewal.md (J5 row), membership-life.md · renewal.service.ts (no-term check)
- F-157 · FIXED · memberships-and-renewal.md (J5 row: days 0,2,6,13), membership-life.md, order-and-time.md · dunning default [2,4,7]
- F-158 · FIXED · memberships-and-renewal.md (J2, J5), membership-life.md · resolveRenewalPrice
- F-159 · FIXED · memberships-and-renewal.md (J5 What else), membership-life.md, side-effects.md, paying-for-a-record.md (J3 row) · SubscriptionCycle + invoice
- F-160 · FIXED · memberships-and-renewal.md (J5 row), side-effects.md · renewal refill
- F-161 · FIXED · membership-plans.md (J3), membership-life.md · purchasable.service.ts:38-40
- F-162 · FIXED · paid-online.md (row) · already right in notices-from-outside
- F-163 · FIXED · topping-up.md (J4 rows), wallet-top-up-and-spending.md, side-effects.md · src/services/payments/wallet-deposit-refund.decorator.ts (a notice naming no amount changes nothing, logged)
- F-164 · FIXED · already right · src/controllers/webhooks/payment-webhook.controller.ts mapStatus
- F-165 · PARTLY · paying-for-a-record.md (item 1) · webhook and reject fixed (payment-webhook.controller.ts:55-56); the payer's own second proof still nulls the omitted half: src/services/payments/payment-receipt.service.ts:172 with src/repositories/payments/payment-transaction.repository.ts:185
- F-166 · FIXED · already right · src/repositories/wallet/wallet.repository.ts:687
- F-167 · FIXED · already right · payment_transactions_tracking_seq
- F-168 · FIXED · paying-for-a-record.md (J2, J3 rows), payment-methods.md (map) · src/services/payments/payment-receipt.service.ts awaitsReceipt; my-payments.service.ts toPaymentRecord
- F-169 · PARTLY · payment-review.md (item 1, J1 row) · outgoing attempts refused (payment-settlement.service.ts:787-789, `payment.outgoing_not_confirmable`); a PENDING online IN attempt can still be confirmed (only FAILED/CANCELLED refused, :782)
- F-170 · FIXED · topping-up.md (J3 row), wallet-top-up-and-spending.md · wallet_deposits.provider_product_id
- F-171 · FIXED · already right · wallet.service.ts:257 ADMIN_KEY_PREFIX
- F-172 · FIXED · 02-people/close-reopen-and-erase-an-account.md · admin-user.service.ts:deleteUserForAdmin
- F-172 · FIXED · data-copy-and-erasure.md (step 7, rows, item 2) · src/services/user/admin-user.service.ts deleteUserForAdmin:741-759
- F-173 · FIXED (already marked; checked) · content-fields.md (J4 steps, order and time) · content-field.repository.ts rename carries; count inside the transaction
- F-174 · FIXED (already marked; checked) · already right in content-fields.md
- F-174 · FIXED (already marked; checked) · spec-groups-and-keys.md (row added for spec.subfield_has_values)
- F-175 · FIXED (already marked; checked) · content-fields.md (audit of option removal added) · content-field-admin.service.ts audits ContentFieldOptionRemoved
- F-176 · FIXED (already marked; checked) · already right · field-set.service.ts countSpecValuesHoldingItemMember
- F-177 · FIXED · content-types.md (was cited open) · content-type.repository.ts:updateContentTypeKeepingSale / mergeContentTypeSale
- F-177 · FIXED (already marked in sale-rules.md; checked) · sale-rules.md (Order and time rewritten)
- F-178 · FIXED (already marked; checked) · content-types.md (J5 step 1 names autoShortLink, 422 row)
- F-178 · FIXED (already marked; checked) · already right in sale-rules.md
- F-179 · FIXED (already marked; checked) · spec-forms.md (J3 row), spec-groups-and-keys.md (J3 row)
- F-180 · FIXED · finding-and-writing-entries.md (map, J4) · entry-term.service.ts:47,61
- F-181 · FIXED · blocks.md (J2) · entry-block-admin.service.ts:238-252
- F-182 · FIXED · rows-and-layout.md (J5 What else changes / Order and time) · layout-template.service.ts:260 (one transaction), 284-285
- F-183 · FIXED · versions-trash-and-restore.md (J1 row, What else changes) · entry-admin.service.ts rollback `claimSharedValues`
- F-184 · FIXED · versions-trash-and-restore.md (J1 row) · entry-admin.service.ts rollback clears both schedule times
- F-185 · FIXED · versions-trash-and-restore.md (J2 What else changes) · entry-admin.service.ts `deleteEntryForAdmin`, second bust after `softDeleteEntry`
- F-186 · FIXED · already right · album-download.service.ts:87-111; album-lead.service.ts:196
- F-187 · PARTLY · assist.md, translation-review.md, translating-records.md (its item now says Partly fixed) · fixed for a forced translation (translate-job.service.ts:750 `unpublishEntryForAdmin`); still open for an accepted assist answer on a published entry (assist.service.ts:412-488 `applyAccepted` does not touch the status)
- F-187 · FIXED · translations.md (J4 row, item 1) · translate-job.service.ts:750-755 `unpublishEntryForAdmin`
- F-188 · FIXED · running-the-instance.md, translating-records.md · translate-job.service.ts:462 (`job_error`), :909 `sweepStaleTranslationJobs` (`job_stalled`)
- F-188 · FIXED · translations.md (state diagram, J4 rows, item 3) · translate-job.service.ts:474 (`job_error`), `sweepStaleTranslationJobs` :912 (RUNNING 1 h / QUEUED 24 h, `job_stalled`)
- F-189 · FIXED · translating-records.md · translate-job.service.ts:240 (lock per entry, 409 `translation_job.already_active`); bulk-translate.service.ts:340 `already_running`
- F-190 · FIXED · already right · assist/actions.ts:136 `candidateTerms`; assist.service.ts:480 adds to the terms
- F-191 · FIXED · building-forms.md (J2 row, step 4) · form-admin.service.ts:484
- F-191 · FIXED · building-forms.md (J2 row, step 4) · form-admin.service.ts:484
- F-192 · FIXED · building-forms.md (J3 What else changes, Order and time) · form-admin.service.ts `removeForm` → `deleteFormIfEmpty`
- F-192 · FIXED · building-forms.md (J3 What else changes, Order and time) · form-admin.service.ts `removeForm` → `deleteFormIfEmpty`
- F-193 · FIXED · building-forms.md (J1 step 4, row) · form-admin.service.ts:271-276
- F-193 · FIXED · building-forms.md (J1 step 4, row) · form-admin.service.ts:271-276
- F-194 · FIXED · imports.md (importer table; item 7 turned Fixed) · definitions/prices.import.ts: typeKey/locale narrowing, `transfer.import.price.ambiguous_reference`
- F-195 · FIXED · return-and-refund.md, membership-life.md, side-effects.md · src/services/order/claim/default-process.ts:180 effect.revoke_returned_lines
- F-196 · FIXED · link-checks.md (map, J1 row removed) · queues.ts:660 `link-check-${runId}`
- F-197 · FIXED · upload-policies.md (J5 row removed) · upload-policy.controller.ts:104 `regenerate-${policy.id}`
- F-198 · FIXED · uploading-files.md (J1 row "today for ever" removed) · queues.ts:609 `scan-${assetId}`
- F-199 · FIXED · draft-delivery-and-finalising.md, editing-a-placed-order.md, refunds.md (stale "operator cannot cancel") · effects.ts `guard.customer_confirmed` (`order.cancel_reason_required`)
- F-200 · FIXED · already right · order-edit.service.ts:orderEditPolicy (reopened → mayEditAddress)
- F-201 · FIXED · order-workflow.md (stale J2 row "200, next boot refuses" removed) · workflow-admin.service.ts:353-370
- F-202 · FIXED · order-workflow.md · order-desk.service.ts:expireStaleDrafts
- F-203 · FIXED · delivery-windows-and-slots.md (Seen 1 given its source; "Who books a seat: only an operator" corrected to buyer and operator) · src/models/checkout/checkout.schemas.ts (`deliverySlotId`, `deliveryDate`, `deliveryFormAnswers`, `shippingMethodKey`), delivery-window.service.ts `resolveDeliverySelection`
- F-203 · FIXED (already marked; checked) · checkout.md (map no longer a dead end) · POST /checkout takes deliverySlotId, deliveryDate, deliveryFormAnswers
- F-204 · FIXED · already right · order-desk.service.ts:setDraftShipping/draftShippingOf (deliveryFormAnswers)
- F-205 · OPEN · checkout.md (F-number added, place moved) · src/services/checkout/checkout.service.ts:169
- F-206 · FIXED (already marked; checked) · paying-an-order.md (J2 step 1, redirect row) · payment-link.controller.ts redirectUrl
- F-207 · FIXED (already marked; checked) · return-desk.md (J4 step 2, item 8) · claim/effects.ts:claimShippingMinor
- F-208 · DELIBERATE · terms-documents.md · still no route uses requiresAcceptance; the decision is stated in the published description of isRequired (src/models/documents/terms.schemas.ts; api-versioning "Documentation: the published description of `isRequired`")
- F-209 · FIXED · customer-tax-and-vat-ids.md (prose no longer names the registry; the setting value `vies` kept as code) · src/services/commerce/tax/vat-id-validator.ts:71
- F-210 · FIXED · campaigns.md (the "more than 90 %" row now says the lowest type ceiling, 90 by default) · src/services/commerce/campaign-admin.service.ts:maxDiscountBasisPoints, stackableByDefault
- F-211 · FIXED · shipping-zones-and-rates.md (Seen 2 given its source) · src/services/shipping/shipping.panel.ts: no `shipping_free_zone` field left
- F-212 · FIXED · tax-classes-and-zones.md (row `kind: ZERO`, new J2 row 409 `tax.class_still_charges`), tax-rates.md (new J1 row 422 `components`: `tax.class_is_untaxed`) · src/services/commerce/tax/tax-admin.service.ts:assertRateFitsClass, updateTaxClassForAdmin
- F-213 · FIXED · tax-rates.md (J2 said "There is no route to delete it"; now tells `DELETE /admin/tax/rates/{id}`: `tax.edit`, 204, 403 `tax.rates_are_the_instances`, 404 `tax.rate_not_found`, audit `tax_rate.delete`); tax-classes-and-zones.md already right · tax-admin.service.ts:deleteTaxRateForAdmin, controllers/commerce/admin-tax.controller.ts:deleteTaxRate
- F-214 · FIXED · serials-and-warranty.md (item corrected: it is `sellPieceToOrder`, not `markProductSold`) · reservation.repository.ts:sellPieceToOrder :1103-1121; no backfill, so old lines name no piece
- F-215 · FIXED · already right (item verified) · warranty.service.ts:warrantyForSerial; J1 step 3 corrected: a serial outside reach is `404 inventory.item_not_found`, not `inventory.warranty_not_found`
- F-216 · FIXED · currencies-and-rates.md (claim verified; Settings line and J3 corrected) · refresh.service.ts `rateMaxAgeDays`, ops-alerts.service.ts `sweepStaleRates`; both settings now declared (setting-specs.ts:418, read-setting-specs.ts:534)
- F-217 · FIXED · broken-addresses.md (Who sentence), redirects.md (J2 row, no longer a dead end); media-library.md already right · read-setting-specs.ts:425-445 (`not_found_*`, `redirect_allowed_hosts`), :450 (`orphan_asset_grace_days`)
- F-217 · FIXED · serials-and-warranty.md (Settings line), stock-movements.md (Settings line) · src/services/settings/read-setting-specs.ts (inventory_serial_verification_enabled/fields, commerce_stock_low_alert, commerce_stock_drift_alert, waitlist_claim_window_hours declared)
- F-218 · PARTLY · back-in-stock-waitlist.md · src/services/inventory/waitlist.ts:notifyWaitlistForUnit (the dedupeKey `waitlist:<id>:<moment>`, so a rejoin is mailed again); the remainder is by design, not an owed fix: told once and not bought, then asking again without leaving, still writes nothing (joinWaitlist :158-175), as the module's head comment intends ("nobody is told twice about one restock")
- F-219 · FIXED · back-in-stock-waitlist.md · src/services/notifications/events/inventory.events.ts (`shopUrl`, `leaveUrl`), waitlist.ts:notifyWaitlistForUnit (getStorefrontUrl, apiBaseUrl); the product is still not linked
- F-220 · FIXED · moderation-desk.md (item 1 count sentence corrected) · ugc-read.service.ts:179 `replies`
- F-220 · FIXED · moderation-desk.md (item 1 count sentence corrected) · ugc-read.service.ts:179 `replies`
- F-221 · FIXED · already right (item 6); my-posts J4 Result now says "of the post's organisation" · ugc-engagement.service.ts:83
- F-221 · FIXED · already right (item 6); my-posts J4 Result now says "of the post's organisation" · ugc-engagement.service.ts:83
- F-222 · FIXED · submissions-inbox.md (J1 file paragraph: scan check, key, audit action; row `file: null`) · form-submission-admin.service.ts `openSubmissionFile`
- F-222 · FIXED · submissions-inbox.md (J1 file paragraph: scan check, key, audit action; row `file: null`) · form-submission-admin.service.ts `openSubmissionFile`
- F-223 · FIXED · newsletter.md (J1 rows: expired link and lost mail no longer dead ends; IP limit) · newsletter.service.ts `confirmDedupeKey(email, rawToken)`
- F-223 · FIXED · newsletter.md (J1 rows: expired link and lost mail no longer dead ends; IP limit) · newsletter.service.ts `confirmDedupeKey(email, rawToken)`
- F-224 · FIXED · already right · ugc-config.service.ts:26-28
- F-225 · FIXED · translations.md (J4 row) · translate-job.service.ts:265-268
- F-226 · FIXED · assist.md · routes/admin/automation-providers.routes.ts, provider-config.service.ts
- F-227 · FIXED · places.md, site-bootstrap.md · reference/reference.service.ts:42
- F-228 · FIXED · already right · admin-nav/nav.service.ts:92 `hidden`
- F-229 · FIXED · building-forms.md (J2 rows, J4 row, item 3: kept-on-form is deliberate) · form-admin.service.ts:400-428
- F-229 · FIXED · building-forms.md (J2 rows, J4 row, item 3: kept-on-form is deliberate) · form-admin.service.ts:400-428
- F-229 · FIXED (already marked; checked) · already right · content-type-admin.service.ts:attachFieldToType `body.required ?? field.requiredByDefault`
- F-230 · FIXED · labels.md (Fixed line corrected: case documents and profiles are read through `GET /admin/labels/records/...`) · label.service.ts:644 `labelsVisibleOn`, :673 `withLabelFilter`, :588 `labelsOnRecord`
- F-231 · FIXED · timeline.md (map, J1 entry row) · timeline.service.ts:139 `recordTimelineNode`, :475
- F-232 · FIXED · roles.md (who, J2 row), change-history.md (who, map, J3 row) · guards.ts:133 `assertMayGrant` (`instance:manage` decides `UNASSIGNED_BY_DEFAULT`)
- F-233 · FIXED · roles.md (J2 rows) · models/admin/role.schemas.ts:43 `grantableCapabilities`
- F-234 · FIXED · memberships-and-renewal.md (J1, J3, J4, J5), membership-life.md, side-effects.md · member-notices.ts notifyMandateChanged (sent for replaced, attached, unusable; not for a removed card), renewal.service.ts charge_upcoming, effects.ts:729 new_member.ops
- F-235 · FIXED (already marked; checked) · reminders.md (preconditions, table row added) · reminders/reference-data.ts membership.expiring
- F-236 · FIXED (already marked; checked) · reminders.md (J3 Result rewritten; it still told the dropped job) · reminders/scheduler.ts reminderJobIdFor(occurrenceId, target)
- F-237 · FIXED (already marked; checked) · already right · reminders/scanners.ts unclaimed(...)
- F-238 · FIXED (already marked; checked) · broadcasts.md (row "queue does not answer", map) · broadcast.service.ts sendBroadcast 503 broadcast.queue_unavailable, revertQueuedBroadcast
- F-239 · PARTLY · channels.md, events-and-routing.md · channel test fixed (channel-admin.service.ts testDestinationFor, test_render_refused); the event test still passes the operator's email as recipient for SMS/push/inbox (event-admin.service.ts:440, :513), recorded as a Found in events-and-routing.md item 9
- F-240 · FIXED (already marked; checked) · preferences-and-opt-out.md (J1 step 1 `consent`, "marketing on, never subscribed" row) · notification-preferences.service.ts requestConsent
- F-241 · FIXED (already marked; checked) · already right · config.service.ts vapidPublicKey
- F-242 · FIXED (already marked; checked) · already right · push.provider.ts ChannelSendError
- F-243 · FIXED (already marked; checked) · delivery-log-and-tracking.md (the `&amp;` row still told the old redirect) · tracking/rewrite.ts decodeAttribute
- F-244 · FIXED (already marked; checked) · reminders.md (auto-cancel row) · reminders/scanners.ts orderUnpaidScanner
- F-245 · FIXED (already marked; checked) · already right · reminders/scheduler.ts overFrequencyCap
- F-246 · FIXED · case-documents.md (status query added; J2 step 1) · src/routes/admin/cases.routes.ts `/documents`, `cases.list`
- F-247 · FIXED · export-schedules.md (J1 row now `400 transfer.reason_not_required`) · export/schedule.service.ts:createSchedule → gate.ts:resolveExportReason
- F-248 · FIXED · export-schedules.md (J2 step 2; race row replaced), report-schedules.md (race row removed) · export/schedule.service.ts `enqueue: false`; reports/schedule.service.ts same
- F-249 · FIXED · exporting-a-list.md ("Today step 6 has no token" removed; 404 for an import's job) · export.service.ts:resolveDownloadByJob
- F-250 · FIXED · imports.md (preview rows now 400 with keys; J1 RTL row; upload row for `400 transfer.import.file.unsupported_format`, upload-gate.ts:80) · parse-file.ts:ImportFileError, apply.ts:ApplyRefused (400)
- F-251 · FIXED · imports.md (row now 120 s) · preview.ts:195 IMPORT_TRANSACTION_OPTIONS
- F-252 · FIXED · imports.md (best_effort row points to /failures) · import.controller.ts:downloadImportFailures
- F-253 · FIXED · case-desk.md (organisation line) · case.service.ts:83 `organizationId: entry.organizationId`; old cases stay in root
- F-254 · FIXED · own-cases.md (J2 row, What else changes, and J1 Order and time: two simultaneous submits now send two of each notice), case-desk.md (What else changes) · case.service.ts:152/165, case-admin.service.ts:241 dedupe by event id
- F-255 · FIXED · reading-reports.md (J2 rows: retry after failure, expired ready, refresh=hard) · report-jobs.ts:enqueueRun (job id per claim), report.controller.ts:getReportRun
- F-256 · FIXED · report-schedules.md (J2 row "may see personal columns" now delivered without them) · reports/schedule.service.ts:681 impersonalColumnKeys
- F-257 · FIXED · panel-shell.md · admin-search/entries.search.ts:26 (every enabled language)
- F-257 · FIXED · publishing-and-scheduling.md (item 5), finding-and-writing-entries.md (J1 row), reading-the-site.md (J1 rows) · `localeOrDefault` in album-lead:71, entry-admin:220,418, content-read. The preview link carrying no locale is a separate point, filed as a new un-numbered Found
- F-257 · FIXED · already right (own-cases.md item 2) · case.service.ts:73, case-config.service.ts:184 localeOrDefault
- F-257 · FIXED · searching-and-saving.md (J1 row; item 2 already right) · search.service.ts:172 `localeOrDefault`
- F-257 · FIXED · searching-and-saving.md (J1 row; item 2 already right) · search.service.ts:172 `localeOrDefault`
- F-257 · FIXED · browsing-the-shop.md (claim verified, rewritten; J2/J4/J5 rows corrected) · content-read.service.ts `getPublishedEntry` → `localeOrDefault`; catalog controllers pass `undefined` locale
- F-258 · FIXED · 02-people/privacy-and-retention.md · data-export.service.ts:sweepAbandonedExports
- F-259 · FIXED · 02-people/privacy-and-retention.md · data-export.service.ts:278 storefront link
- F-260 · FIXED · already right in abuse-control.md; signing-in.md (J2 otp_request), administrator-access.md (J4 reset completion) · abuse-gate.ts:buildAbuseFailureCounter, src/routes/admin/auth.routes.ts:108-110
- F-261 · FIXED · assist.md · automation/suggestion-quality.service.ts:182
- F-262 · FIXED · visitor-guest-account.md · src/services/order/guest-orders.decorator.ts, order.repository.ts:595 claimGuestOrdersByAddress
- F-263 · FIXED · visitor-guest-account.md · linking called from email-verification.service.ts:84, auth.service.ts:303, google-auth.service.ts:245
- F-264 · FIXED · abuse-control.md (item 2) · src/services/security/ip-block.service.ts:recordAbuseFailure (returning > 0 → `*`)
- F-265 · FIXED · abuse-control.md (J3 rows, What else changes, item 3; the row after a lift says a second automatic block within 24 hours is `*`, since `returning` ignores `liftedAt`), README.md · ip-block.service.ts:528 liftBlock, resetCounters
- F-266 · FIXED · abuse-control.md (J2 row, item 4) · ip-block.service.ts:467 isIP → ip_block.address_invalid
- F-267 · FIXED · account-history.md (J1 step 1, item 2); 02-people/sessions-and-activity.md · activity-feed.service.ts:listSecurityActivity OR branch
- F-268 · FIXED · already right · src/i18n/messages/en/security.ts:30-36
- F-269 · FIXED · contact-numbers.md (race row, item 2) · src/services/account/user-phone.service.ts:addPhone, editPhone, removePhone
- F-270 · FIXED · contact-numbers.md (malformed rows, item 3) · user-phone.service.ts:normaliseOrRefuse completePhoneNumber
- F-271 · FIXED · identities-and-hand-off.md (last-identifier row, item 3); 02-people/create-and-correct-an-account.md · src/repositories/identity/external-identity.repository.ts:unlinkIdentityIfNotLast
- F-272 · FIXED · passkeys.md (wrong-domain row, item 3) · webauthn.service.ts:finishWebAuthnRegistration catch
- F-273 · FIXED · passkeys.md (twice row, item 4) · webauthn.service.ts spendChallenge, isUniqueViolation → security.webauthn_challenge_used
- F-274 · FIXED · passkeys.md (J1 rows, lost-network row, item 5), authenticator-and-recovery.md (J3 passkeys-only row: self-service path, operator as fallback) · webauthn.service.ts:issueRecoveryCodesIfUnrecoverable
- F-275 · FIXED · already right (password-and-step-up.md J1/J5, item 2) · src/services/security/step-up.service.ts:performStepUp
- F-276 · FIXED · second-step.md (J3 rows, item 2), signing-in.md (J4 row), administrator-access.md (J1 503 row) · password-login.ts:sendSuspicionCode, 503 auth.otp.channel_unavailable
- F-277 · FIXED · already right (authenticator-and-recovery.md J5; added the 403 `security.second_factor_is_the_instances` row), administrator-access.md (J4 lost-phone row), README.md; 02-people/sessions-and-activity.md · two-factor.service.ts:removeSecondFactorForAdmin
- F-278 · FIXED · 02-people/address-book.md · address.repository.ts:updateAddress
- F-279 · FIXED · 02-people/address-book.md · address.repository.ts:lockAddressBook, migration 20261224100000_address_one_default
- F-280 · FIXED · 02-people/address-book.md · history/registry.ts Address target, captureChange in address.repository.ts
- F-281 · FIXED · 02-people/create-and-correct-an-account.md · admin-user.service.ts:updateUserForAdmin catch
- F-282 · FIXED · 02-people/create-and-correct-an-account.md · admin-user.service.ts:changeUserEmailForAdmin
- F-283 · FIXED · 02-people/create-and-correct-an-account.md · admin-user.service.ts assertEnabledLocale/getDefaultLocale
- F-284 · FIXED · 02-people/find-and-open-a-person.md, merge-two-accounts.md · admin-user.service.ts:readUserForAdmin GoneError `user.merged`
- F-285 · FIXED · 02-people/find-and-open-a-person.md · admin-user.service.ts:exportUsersCsv
- F-286 · FIXED · 02-people/my-profile.md · phone-change.service.ts:confirmPhoneChange
- F-287 · FIXED · 02-people/my-profile.md, profile-fields.md · profile.service.ts:updateProfile catch
- F-288 · FIXED · 02-people/privacy-and-retention.md · data-export.service.ts:sweepExpiredExports
- F-289 · FIXED · 02-people/privacy-and-retention.md · privacy-request.service.ts exportStatusByTheClock
- F-290 · FIXED · 02-people/profile-fields.md · values.ts:resolveProfileMetadata
- F-291 · FIXED · 02-people/profile-fields.md · profile-field.schemas.ts defaultSort [sortOrder, key]
- F-292 · FIXED · 02-people/profile-fields.md · profile-field.repository.ts:countUsersHoldingProfileValue
- F-293 · FIXED · 02-people/roles-of-a-person.md · admin-user.controller.ts:patchUserRole `if (changed)`
- F-294 · FIXED · 02-people/support-visits.md · support-visit.service.ts:238-243
- F-295 · FIXED · 02-people/support-visits.md · impersonation.service.ts:174 `impersonation.subject_disabled`
- F-296 · FIXED · bulk-actions.md (map, J2 step 1, item 1) · bulk.service.ts:132 rehearsal runs `def.check` per id
- F-297 · FIXED · labels.md (J4, item 2) · label.service.ts:417 `deleteLabel` (`assignmentsRemoved` over the tree, `childrenRemoved`)
- F-298 · FIXED · labels.md (who, J1 row, item 4) · label.service.ts:155 `assertMayListLabels`
- F-299 · FIXED · organization-members-and-invitations.md (J4 row, item 3) · membership-admin.service.ts:254 `updateMember` (one write)
- F-300 · FIXED · organization-members-and-invitations.md (J1 rows, item 4) · invitation.service.ts:152 `inviteToOrganization` (expired closed in the transaction; only `isUniqueViolation` answers pending)
- F-301 · FIXED · organizations.md (map, J3, J4, item 4) · organization-admin.service.ts:365
- F-302 · PARTLY · roles.md (J5 step 2, rows, item 4) · role-admin.service.ts:511 counts assignments and memberships and moves members; open invitations naming the role are still not counted and lose it by set null (prisma/schema/kernel/organizations.prisma:309)
- F-303 · FIXED · already right (roles.md J3, J4, item 5) · role-admin.service.ts `assertEditSurvivesSync`
- F-304 · FIXED · roles.md (who, J3 row, item 7) · guards.ts:170 `assertMayChangeGrants`
- F-305 · FIXED · roles.md (J3 what else changes, item 8), change-history.md (who table) · history/registry.ts:211 `scope: "values"`
- F-306 · FIXED · saved-views.md (who, map, J2 row, item 1) · saved-view.service.ts:156 `requireOwnedView` (`settings:manage` for an ownerless shared view); the widening of an orphan to all stays, deliberate per saved-view.repository.ts:180 (#689)
- F-307 · FIXED · saved-views.md (J3 row, item 2) · saved-view.repository.ts `updateView` (clears the new audience's defaults)
- F-308 · OPEN · saved-views.md (F-number added, lines updated) · saved-view.repository.ts:228 `setDefaultView` / :242 `audienceOf`
- F-309 · FIXED · service-clients.md (J2 rows, item 1) · service-clients.ts:137 `assertScopesAddable`
- F-310 · FIXED · storefront-keys.md (J row, what else changes, item 1) · storefront-key.controller.ts:52 `if (revoked)`
- F-311 · FIXED · timeline.md (J2 row, order and time, item 2) · timeline.service.ts:382 `updateMany` on `confirmedAt: null`
- F-312 · FIXED · timeline.md (J2 what else changes, item 5) · timeline.service.ts:459 `timeline-confirm:${nodeId}`
- F-313 · FIXED · assist.md · plugins/errorHandler.plugin.ts:411 (ProviderError → 502 `automation.provider_failed`)
- F-314 · FIXED · assist.md · models/assist/assist.schemas.ts (empty `value` allowed); assist.service.ts:508 (`assist.value_required` for the non-alt actions)
- F-315 · FIXED · dashboard.md · dashboard-widget.repository.ts `EMPTY_LAYOUT_MARKER`; layout.service.ts:217
- F-316 · FIXED · dashboard.md · dashboard-widget.repository.ts `replaceLayoutForAdmin` with `isKept`; layout.service.ts:171 (a tile whose module is uninstalled is still dropped by the next save)
- F-317 · FIXED · features.md · feature-flags.service.ts:240 (`errorKey`); controllers/features/admin-feature.controller.ts:42
- F-318 · FIXED · features.md · feature-flags.service.ts:75 `withFeatureLock` with `storedStates(tx)`
- F-319 · FIXED · glossary-and-memory.md · glossary.service.ts:303 `auditWrite` (`glossary_term.*`)
- F-320 · FIXED · glossary-and-memory.md · glossary.service.ts:273 `assertTargetLocales`
- F-321 · FIXED · places.md · geo/division-admin.service.ts:318
- F-322 · FIXED · places.md · models/geo/division.schemas.ts:133
- F-323 · FIXED · places.md · division-admin.service.ts:377 (`geo.named_by_shipping_zone`)
- F-324 · FIXED · places.md · division.repository.ts `lockTree`, :153
- F-325 · FIXED · places.md · division.repository.ts:172-179; division-admin.service.ts:386
- F-326 · FIXED · probes-and-metrics.md, realtime.md · lib/queue/connection.ts `createBoundedRedisConnection` (1 s); rateLimit.plugin.ts:164-239; health.routes.ts:62
- F-327 · FIXED · realtime.md · realtime/serve.ts:79-86
- F-328 · OPEN · realtime.md (F-number added, lines updated) · serve.ts:73 spends the ticket before :92 and :98; ws.ts:226 before :241 and :251
- F-329 · FIXED · running-the-instance.md · system/queues.service.ts `withinBound` in listFailedJobs and retryFailedJob
- F-330 · FIXED · settings.md (existing Fixed claim corrected: any change of group on update is 422 `settings.group_cannot_change`) · settings.service.ts:631-641
- F-331 · FIXED · settings.md · settings.service.ts:650-664
- F-332 · FIXED · settings.md · settings.service.ts:173 `assertLocalesRule`
- F-333 · FIXED · translating-records.md · automation/start-guard.ts `assertAutomationEnabled` (translate-job.service.ts:200, bulk-translate.service.ts:267)
- F-334 · FIXED · translating-records.md · start-guard.ts `assertCallsWithinAllowance`; bulk-translate.service.ts:169, :291
- F-335 · FIXED · translation-review.md · translation-review.service.ts:270-285 (`version`, 409 `common.changed_since_read`)
- F-336 · PARTLY · translation-review.md · translation-review.service.ts:378-406 records `reason`, `rejectedAt`, shown on the queue and sheet; left: the queue's order does not change, so a rejected page stays at the top
- F-337 · FIXED · translation-review.md · entry-admin.service.ts:620 (`seo`); taxonomy/entry-term.service.ts:218 (`terms`)
- F-338 · FIXED · content-fields.md · src/services/content/mappers.ts:toContentFieldDTO carries fieldSetKey
- F-339 · FIXED · content-fields.md · content-field-admin.service.ts:deactivateContentFieldDef calls bustTypesAttaching (pages + facets)
- F-340 · FIXED · content-fields.md (map, J5 order and time) · content-type-admin.service.ts:attachFieldToType refuses content.field_inactive
- F-341 · FIXED · content-fields.md · src/services/content/field-targets.ts:assertFieldTargetsExist, called on create and update
- F-342 · FIXED · content-fields.md · content-field.repository.ts:countEntriesHoldingField excludes JSON null
- F-343 · FIXED · content-fields.md · content-field-admin.service.ts:editContentFieldDef audits content.field_widened
- F-344 · FIXED · content-types.md · content-type-admin.service.ts:placesNamingField / detachFieldFromType → 409 content.field_referenced_by_type
- F-345 · FIXED · content-types.md · content-type-admin.service.ts:attachFieldToType, attachFieldAtFreePosition under the type's lock
- F-346 · FIXED · field-metadata.md · src/services/content/field-metadata.service.ts passes field.helpText as `help`
- F-347 · FIXED · field-sets.md · field-set.service.ts:updateFieldSetForAdmin busts types attaching owners + refreshSpecForm
- F-348 · FIXED · field-sets.md · field-set.service.ts audit targetType FieldSet ("field_set")
- F-349 · FIXED · field-sets.md, content-fields.md · field-set.service.ts clears fieldSetKey of a retyped owner; content-field-admin.service.ts:editContentFieldDef clears it on retype
- F-350 · FIXED · field-sets.md · field-set.service.ts:assertMembersConfigValid on create and update
- F-351 · FIXED · field-sets.md, spec-groups-and-keys.md · spec.schemas.ts key update body takes fieldSetKey; spec-admin.service.ts:updateSpecKeyForAdmin
- F-352 · FIXED · layout-templates.md · layout-template.service.ts:resolveRows + applyTemplateToEntry assertBlockTypeUsable
- F-353 · FIXED · layout-templates.md, content-types.md · content-type-admin.service.ts:removeContentType counts templates
- F-354 · FIXED · layout-templates.md · layout-template.repository.ts OR contentTypeId null
- F-355 · FIXED · layout-templates.md · layout-template.service.ts:createLayoutTemplate catches isUniqueViolation; schema key TYPE_KEY_PATTERN
- F-356 · FIXED · sale-rules.md, README.md · admin.service.ts unset → content-type.repository.ts:mergeContentTypeSale
- F-357 · FIXED · sale-rules.md · sale-rules/validate.ts withheld keys → 403 sale_rules.panel_forbidden
- F-358 · FIXED · spec-forms.md, spec-groups-and-keys.md · src/services/spec/entry-spec.service.ts:getEntrySpecForAdmin filters to live keys
- F-359 · FIXED · spec-forms.md, spec-groups-and-keys.md · src/services/spec/spec-refresh.ts:refreshSpecForm + bustPageDependency("spec_form") in translations
- F-360 · FIXED · spec-forms.md, README.md · spec-admin.service.ts:deleteSpecFormForAdmin clears types' pointer
- F-361 · FIXED · spec-groups-and-keys.md · spec-admin.service.ts:translateSpecKeyForAdmin validates options first
- F-362 · FIXED · spec-groups-and-keys.md · spec-read.service.ts resolveNullableField for unit
- F-363 · FIXED · spec-groups-and-keys.md · spec-admin.service.ts:assertGroupHasMembers on create/update
- F-364 · FIXED · taxonomies.md, README.md · taxonomy-admin.service.ts:deleteTaxonomyForAdmin 409 taxonomy.in_use
- F-365 · FIXED · taxonomies.md · taxonomy-admin.service.ts bustPageDependency("taxonomy") on update/delete
- F-366 · DELIBERATE · taxonomies.md · recorded in docs/endpoints/scenarios/admin-taxonomies/PATCH_admin_taxonomies_id.md:58
- F-367 · FIXED · taxonomies.md · src/services/content/content-page.service.ts busts taxonomies of the entry's terms
- F-368 · FIXED · terms.md · term-admin.service.ts:updateTermForAdmin → updateTermInTree (one write, lock)
- F-369 · FIXED · terms.md · same; checks inside the locked write (read, not run)
- F-370 · FIXED · terms.md · taxonomy-read.service.ts chainIsLive
- F-371 · FIXED · terms.md · term-admin.service.ts translate and delete bust term pages (descendants included)
- F-372 · FIXED · album-downloads.md (J1 row, item 4) · album-lead.service.ts:232 (410 `album.link_revoked` in `assertUsable`, before the fetch)
- F-373 · FIXED · blocks.md (J2, item 3) · entry-block-admin.service.ts:118-130 `visibilityOf`
- F-374 · PARTLY · blocks.md (J1–J4 What else changes, item 4) · entry-block-admin.service.ts:141 `auditBlock` (`entry_block.write`). Kept on purpose: no block version, change record or rollback (recorded in api-versioning.md:8761 section)
- F-375 · FIXED · comments-and-reviews.md (J3 What else changes, item 3), reading-the-site.md (cache table) · ugc-post.service.ts:423, 563
- F-375 · FIXED · my-posts-and-reactions.md (J2 row and Order and time, item 3) · ugc-post.service.ts `deleteOwnPost` → `bustContentPagesForEntry`
- F-375 · FIXED · my-posts-and-reactions.md (J2 row and Order and time, item 3) · ugc-post.service.ts `deleteOwnPost` → `bustContentPagesForEntry`
- F-376 · PARTLY · comments-and-reviews.md (J4 rows, item 4) · migration 20270108100000_ugc_one_review_per_account; ugc-post.service.ts:408. Still open: guests are outside the index by its WHERE clause
- F-377 · FIXED · comments-and-reviews.md (J3 and J4 rows, item 9) · ugc-post.service.ts:298
- F-378 · FIXED · comments-and-reviews.md (item 10) · ugc-spam.ts:31 (`\p{L}\p{N}`, flag `u`)
- F-379 · FIXED · entry-prices.md (J2, J3, item 1), reading-the-site.md (cache table, item 5) · entry-price-admin.service.ts:258, 319; entry-admin.service.ts:630; content-page.service.ts:397 (facets)
- F-380 · FIXED · entry-prices.md (Who, J1, J3, item 2), README.md · entry-prices.routes.ts:32-34
- F-381 · FIXED · entry-prices.md (J2, J3, item 3) · entry-price-admin.service.ts:136 `auditShape`, 271-272, 327
- F-382 · FIXED · finding-and-writing-entries.md (J1 row, item 2) · entry.repository.ts:657 (`isTemplate: "is_template"`)
- F-383 · FIXED · finding-and-writing-entries.md (J2 rows, item 5) · entry-admin.service.ts:418-420 `assertEnabledLocale`
- F-384 · FIXED · finding-and-writing-entries.md (map, J3 rows, item 7) · entry-admin.service.ts:516-518; content-entry.schemas.ts:221
- F-385 · FIXED · page-tree.md (Order and time, item 1), versions-trash-and-restore.md (J2 row) · entry-hierarchy.service.ts:358-427 `recordPathMoves`
- F-386 · FIXED · publishing-and-scheduling.md (map, J3 rows, Order and time, item 1) · content-schedule.service.ts:55 (delivery key by entry, time and reason)
- F-387 · FIXED · publishing-and-scheduling.md (item 2) · content-schedule.service.ts:113-119
- F-388 · FIXED · publishing-and-scheduling.md (Order and time, item 3) · content-schedule.service.ts:133-141; entry.repository.ts:1021 `exceptIds`
- F-389 · FIXED · publishing-and-scheduling.md (J1 step 2, row, item 4) · content-read.service.ts:125, 344, 765-794; content.routes.ts:392 `at`
- F-390 · FIXED · publishing-and-scheduling.md (J3 rows, item 8) · entry-admin.service.ts:765-773 (422 `entry.template_cannot_publish` with field `entry.schedule_template`; 409 `entry.schedule_already_published`)
- F-391 · FIXED · reactions-and-reading.md (J3, item 2) · related-entries.service.ts:173-235 swaps in the sister in the reader's language. By design (the code's comment), an entry with no such sister stays listed in its own language
- F-392 · FIXED · reactions-and-reading.md (J3, item 3) · related-entries.service.ts:191-205
- F-393 · FIXED · reading-the-site.md (J3 What else changes, item 1), reactions-and-reading.md (J2) · content-public.controller.ts:152
- F-394 · FIXED · reading-the-site.md (J1 rows, reads table, item 2) · content-read.service.ts:981-983
- F-395 · FIXED · reading-the-site.md (J4, reads table, item 3) · content-read.service.ts:823-849; content-public.controller.ts:61-79
- F-396 · FIXED · reading-the-site.md (J5 row) · content-breadcrumb.service.ts:146-157
- F-397 · FIXED · reading-the-site.md (J2 row, item 8) · content-read.service.ts:731
- F-398 · PARTLY · rows-and-layout.md (J2, item 4), versions-trash-and-restore.md (stale J2 row removed) · layout-admin.service.ts:362-372. Still open: the audit records the count of destroyed blocks, not their data
- F-399 · FIXED · rows-and-layout.md (Who, J1 row, J2, item 5), README.md · content-entry-layout.routes.ts:46-49
- F-400 · FIXED · specs-and-comparison.md (Who, J1 to J3, item 4) · content.routes.ts:274, 414; content-entries.routes.ts:907, 928 `requireFeature("specs")`
- F-401 · FIXED · translations.md (J3, item 4) · entry-translation.service.ts:262-268, 308-313 `moveClaims`. Shared values not being made equal on a link is filed as a new un-numbered Found
- F-402 · FIXED · translations.md (J2 row, J3 Order and time, item 6) · entry-translation.service.ts:100; entry-admin.service.ts:473
- F-403 · FIXED · versions-trash-and-restore.md (J2, J3, item 5), finding-and-writing-entries.md (J2 row) · entry-admin.service.ts:951-957 `releaseGroupClaims`; entry-restore.service.ts:159-163
- F-404 · FIXED · link-checks.md (Who, J2 row, item 2) · admin-link-check.controller.ts `contextOf(request, permission)`
- F-405 · FIXED · link-checks.md (map, J1 row and Order and time, item 3) · link-check.service.ts `sweepStaleLinkChecks` (2 h, `link_check.stalled`), called by `startLinkCheck` and link-check.worker.ts
- F-406 · FIXED · media-library.md (J4 What else changes, item 2, item 10) · media.service.ts `deleteMedia` (`media.deleted` / `media.force_deleted`, `forced`)
- F-407 · FIXED · media-library.md (map, J3 step and rows, J4 row, item 3) · asset.repository.ts `entriesNamingAsset` (own organisation, `deleted_at IS NULL`); attachment.service.ts `usagesOf`/`countUsages`
- F-408 · FIXED · media-library.md (Who, J4 bulk row, item 5) · media.search.ts `permission: "media.list"`; media.bulk.ts `permission: "media.destroy"`
- F-409 · FIXED · menu-items.md (J2 Order and time, item 3) · menu-item-admin.service.ts `updateItemForAdmin` → `moveMenuItem(…, data)`
- F-410 · FIXED · pictures-and-video.md (map, J1 row, J3 step 1 and rows, Order and time, item 2) · media.controller.ts `streamAsset`, `variantEtag`, `REVALIDATE_CACHE_CONTROL`
- F-411 · FIXED · pictures-and-video.md (J3 step 2 and row, item 3), short-links.md (J4 row, item 3) · http-encoding.ts `attachmentDisposition`; short-link-resolver.ts:113 `encodeUrlNonAscii`
- F-412 · FIXED · pictures-and-video.md (J1 and J2 What else changes, item 4) · media.service.ts `setFocalPoint` (bust + `media.focal_point_set`), `setPoster` (`media.poster_set`)
- F-413 · FIXED · pictures-and-video.md (J1 What else changes, item 5), upload-policies.md (item 5) · keys.ts `variantKey` scope; regeneration.service.ts `scopeOf`. Cuts made before keep the old key until rebuilt (see new Found)
- F-414 · FIXED · redirects.md (map, J1 row and Order and time, item 3, item 9) · redirect-resolver.ts `resolveRedirect` counts `cached.ids`
- F-415 · FIXED · redirects.md (J5 step 1 and rows, item 4) · entry-redirect.service.ts `recordPathMoves` (409 `redirect.path_taken_by_rule`)
- F-416 · FIXED · redirects.md (map, J3 row, J5 rows, item 5) · redirect-resolver.ts `walk` (disabled = absent); entry-redirect.service.ts re-enables a disabled automatic rule. A disabled rule typed by hand at the old address stays as the person set it (told in J5)
- F-417 · FIXED · seo-and-sitemap.md (map, J3 rows, J4 step 4, item 1) · entry.repository.ts:831, :994 (`writeEntryTracked`, also by the clock through content-schedule.service.ts); entry-restore.service.ts:201; taxonomy.repository.ts:189; sitemap/address.ts:33-40
- F-418 · FIXED · seo-and-sitemap.md (map, J3 row, item 2) · sitemap/shards.ts:273-278 `regenerateSitemap` on an empty store
- F-419 · PARTLY · seo-and-sitemap.md (J1 row, J3 Result, item 3), short-links.md (item 4 kept as Found with the number) · canonical.service.ts `findEntryByPath`, `build`; sitemap/contributors.ts:165 `withComposedPaths`. Still open: a short link to a composed page goes to the short path (short-link-resolver.ts:140 `entryPublicPath` without `composedPath`)
- F-420 · OPEN · seo-and-sitemap.md (item 4, number added, place moved) · canonical.service.ts:227 `findEntryByPath` has no organisation
- F-421 · OPEN · seo-and-sitemap.md (item 5, number added) · site-jsonld.service.ts:34 `resolveSettingValues` with no organisation
- F-422 · FIXED · seo-and-sitemap.md (J3 Result and row, item 6) · sitemap/render.ts `absolute` → `encodeUrlNonAscii`
- F-423 · DELIBERATE · seo-and-sitemap.md (J1 row, item 8) · canonical.service.ts:171-175: the comment now says a 404 is the honest answer, so code and comment agree
- F-424 · FIXED · short-links.md (map, J1 row, J3 and J4 rows, item 2) · short-link-resolver.ts:139 `deletedAt`; short-link.service.ts:260
- F-425 · FIXED · short-links.md (J1 row, J2 Order and time, J3 row, item 5) · short-link.service.ts `parseExpiry` (422 `short_link.expiry_in_past`), `shortLinkQrCode` `live`
- F-426 · FIXED · short-links.md (J3 rows, item 6) · admin-short-link.controller.ts:179-190 (address hash in the ETag, 304)
- F-427 · FIXED · upload-policies.md (map, J6 row and Result, item 3), uploading-files.md (J3 row) · media.prisma:426 `onDelete: Cascade`
- F-428 · FIXED · upload-policies.md (map, J5 step 2 and row, item 4) · regeneration.service.ts `variantsMatch`
- F-429 · FIXED · uploading-files.md (J3 rows and Order and time, item 3) · upload-grant-sweep.service.ts:194 with `findStalledConfirmedGrants` (upload-grant.repository.ts:146)
- F-430 · FIXED · uploading-files.md (J3 rows, item 4) · upload-grant.service.ts:396-397 (410 `upload_grant.content_rejected`)
- F-431 · FIXED · building-forms.md (item 6, J1), answering-a-form.md (J1 step 1, item 9) · form-public.service.ts `localizeFields`
- F-431 · FIXED · building-forms.md (item 6, J1), answering-a-form.md (J1 step 1, item 9) · form-public.service.ts `localizeFields`
- F-432 · FIXED · collections.md (J4 step, item 1) · collection-read.service.ts:106-110, 239-241
- F-432 · FIXED · collections.md (J4 step, item 1) · collection-read.service.ts:106-110, 239-241
- F-433 · FIXED · collections.md (J4 step, item 2) · collection-read.service.ts:117 `PublicCollection`
- F-433 · FIXED · collections.md (J4 step, item 2) · collection-read.service.ts:117 `PublicCollection`
- F-434 · FIXED · collections.md (J1 row, J4 row, item 3) · collection.repository.ts:182-197; collection-read.repository.ts:157
- F-434 · FIXED · collections.md (J1 row, J4 row, item 3) · collection.repository.ts:182-197; collection-read.repository.ts:157
- F-435 · FIXED · collections.md (J2 step 4, item 4) · collection.repository.ts:302-316
- F-435 · FIXED · collections.md (J2 step 4, item 4) · collection.repository.ts:302-316
- F-436 · FIXED · moderation-desk.md (J1 Result, What else changes, J5 What else changes, item 2) · ugc-admin.service.ts `moderateUgc`, `moderateProfile` (keys with `moderatedAt`)
- F-436 · FIXED · moderation-desk.md (J1 Result, What else changes, J5 What else changes, item 2) · ugc-admin.service.ts `moderateUgc`, `moderateProfile` (keys with `moderatedAt`)
- F-437 · FIXED · moderation-desk.md (J1, J2, item 3), my-posts-and-reactions.md (J4, item 1) · ugc-report.repository.ts `resolveReportsForPost`, counts `resolvedAt: null`
- F-437 · FIXED · moderation-desk.md (J1, J2, item 3), my-posts-and-reactions.md (J4, item 1) · ugc-report.repository.ts `resolveReportsForPost`, counts `resolvedAt: null`
- F-438 · FIXED · moderation-desk.md (J1 step 3, row, item 5) · ugc-admin.service.ts `getUgcForAdmin` (thread by `post.organizationId`)
- F-438 · FIXED · moderation-desk.md (J1 step 3, row, item 5) · ugc-admin.service.ts `getUgcForAdmin` (thread by `post.organizationId`)
- F-439 · FIXED · my-posts-and-reactions.md (J4 Result, item 2) · ugc-admin.service.ts `holdReportedPost`
- F-439 · FIXED · my-posts-and-reactions.md (J4 Result, item 2) · ugc-admin.service.ts `holdReportedPost`
- F-440 · FIXED · my-posts-and-reactions.md (J1 row, What else changes, item 4) · ugc-post.service.ts `editOwnPost` `screenBody`
- F-440 · FIXED · my-posts-and-reactions.md (J1 row, What else changes, item 4) · ugc-post.service.ts `editOwnPost` `screenBody`
- F-441 · FIXED · my-posts-and-reactions.md (J1 row, Order and time, item 5) · ugc-post.service.ts `updateUgcPostBody(..., {status, windowStart, organizationId})`
- F-441 · FIXED · my-posts-and-reactions.md (J1 row, Order and time, item 5) · ugc-post.service.ts `updateUgcPostBody(..., {status, windowStart, organizationId})`
- F-442 · FIXED · my-posts-and-reactions.md (item 6, J2), moderation-desk.md (item 1) · ugc-post.repository.ts:215 `countApprovedComments`
- F-442 · FIXED · my-posts-and-reactions.md (item 6, J2), moderation-desk.md (item 1) · ugc-post.repository.ts:215 `countApprovedComments`
- F-443 · FIXED · newsletter.md (Who, J3 row, item 6), README.md · newsletter-unsubscribe.routes.ts; module.ts:45 (no feature). Method still GET by owner decision
- F-443 · FIXED · newsletter.md (Who, J3 row, item 6), README.md · newsletter-unsubscribe.routes.ts; module.ts:45 (no feature). Method still GET by owner decision
- F-444 · PARTLY · searching-and-saving.md (J3 rows; item 4 relabelled from F-055 to F-444) · saved-article.repository.ts `countSavedArticles` with `readableSavedSql` (`deleted_at IS NULL`) · left: the date rules drop rows after paging (audit)
- F-445 · FIXED · searching-and-saving.md (J2 step 3, item 5) · saved-search.controller.ts `runSavedSearchById` (`getStorefrontUrl`, `storefrontReadScope`)
- F-445 · FIXED · searching-and-saving.md (J2 step 3, item 5) · saved-search.controller.ts `runSavedSearchById` (`getStorefrontUrl`, `storefrontReadScope`)
- F-446 · FIXED · searching-and-saving.md (J2 step 3, item 6) · saved-search.controller.ts (`locale`, `onlyLocale`)
- F-446 · FIXED · searching-and-saving.md (J2 step 3, item 6) · saved-search.controller.ts (`locale`, `onlyLocale`)
- F-447 · FIXED · searching-and-saving.md (Who, J3 row, item 8), README.md · module.ts:33-34
- F-447 · FIXED · searching-and-saving.md (Who, J3 row, item 8), README.md · module.ts:33-34
- F-448 · FIXED · submissions-inbox.md (J2 row, item 2), answering-a-form.md (Result) · form-submission.service.ts:263; form-submission-admin.service.ts:305
- F-448 · FIXED · submissions-inbox.md (J2 row, item 2), answering-a-form.md (Result) · form-submission.service.ts:263; form-submission-admin.service.ts:305
- F-449 · FIXED · submissions-inbox.md (J1 rows, item 3) · form-submission-admin.service.ts:171-177
- F-449 · FIXED · submissions-inbox.md (J1 rows, item 3) · form-submission-admin.service.ts:171-177
- F-450 · FIXED · submissions-inbox.md (Who, J1 row, item 5) · submissions.routes.ts:45-50 `freeToNameOthers`
- F-450 · FIXED · submissions-inbox.md (Who, J1 row, item 5) · submissions.routes.ts:45-50 `freeToNameOthers`
- F-451 · FIXED · back-in-stock-waitlist.md, variants-and-units.md (J4 waiters row) · waitlist.ts:notifyWaitlistForUnit (retiredAt, published product), runWaitlistSweep (`retiredAt: null`)
- F-452 · FIXED · back-in-stock-waitlist.md · waitlist.ts:joinWaitlist (isUniqueViolation → return)
- F-453 · FIXED · back-in-stock-waitlist.md · waitlist.ts:unitOfProduct (ensureImplicitUnit when no unit and no variants)
- F-454 · OPEN · back-in-stock-waitlist.md (F-number added, deliberate-for-now noted) · src/routes/inventory/verification.routes.ts:137-157 (GET still writes; POST twin added; waits for the maintainer per api-versioning "Behaviour: the waitlist, the shop pages and currencies")
- F-455 · FIXED · browsing-the-shop.md · catalog-public.controller.ts `getFacets` passes `request.authUserId`
- F-456 · FIXED · browsing-the-shop.md (J4/J5 rows and steps) · catalog-read.service.ts `getBrand`/`getCollection` take currency, userId, locale; catalog-collections.controller.ts
- F-457 · OPEN (left on purpose, deferred past 1.0) · browsing-the-shop.md · catalog.filters.ts:231/:242/:269 still `price_cents`; recorded api-versioning.md 8499 and docs/STATUS.md (#162)
- F-458 · PARTLY · browsing-the-shop.md · stop-sell fixed: src/utils/unit-on-offer-sql.ts (`unitOnOfferSql`, `offeredAvailability`), variant-read.ts:67, product-unit.repository.ts `projectToSisters`; left: `resolveSaleWindow` (src/services/inventory/sale-window.ts) still opens the product when any unit is open, no per-variant window
- F-459 · FIXED · currencies-and-rates.md (J1, J2 rows) · currency-admin.service.ts `assertDefaultIsActive` → 422 `isDefault: currency.default_must_be_active`
- F-460 · FIXED · currencies-and-rates.md (J1 row, Order and time) · currency.repository.ts `insertCurrency` + unique-violation → 409 `currency.already_exists` in `createCurrencyForAdmin`
- F-461 · FIXED · customer-groups.md (J3 row) · customer-group.repository.ts `addUserToGroup` upsert sets `source: MANUAL`
- F-462 · FIXED · customer-groups.md (J3 row) · customer-group.repository.ts `removeUserFromGroup` keeps row as MEMBERSHIP while `membershipGivesGroup`
- F-463 · FIXED · customer-groups.md (J1 rows, Order and time; J2 row) · customer-group.repository.ts `createCustomerGroup` plain create; `groupWriteConflict` → 409 `customer_group.exists` / `customer_group.default_conflict`; migration 20261226090000_customer_group_single_default
- F-464 · FIXED · customer-groups.md (J2 row) · `countCustomerGroupReferences` counts `plans`; `deleteCustomerGroupForAdmin` 409 `customer_group.in_use` with `plans`
- F-465 · FIXED · granted-memberships.md (map, J3 row, What else changes) · grant.service.ts `revokeMembership` returns as it stands for EXPIRED/CANCELLED
- F-466 · FIXED · granted-memberships.md (J3 row) · grant.service.ts `removeCustomerGroup` counts other ACTIVE subscriptions; used at expiry (subscription.service.ts:563, :742)
- F-467 · FIXED · granted-memberships.md (J2 rows) · grant.service.ts `grantMembership` → 422 `userId: membership.grant_user_deleted`, 422 `endsAt: membership.grant_ends_in_past`
- F-468 · FIXED · granted-memberships.md (J2 What else changes, Order and time) · grant.service.ts `applyCustomerGroup` `createMany skipDuplicates`, called only in `activate`'s transaction (subscription.service.ts:338)
- F-469 · FIXED · price-lists.md (J2 rows) · customer-group-admin.service.ts `updatePriceListForAdmin` (404 `customer_group.not_found`), `readWindow` with stored ends → 422 `validTo: price_list.window_inverted`
- F-470 · FIXED · price-lists.md (map, J1 step 2 and rows), browsing-the-shop.md (price table) · customer-group.repository.ts `findApplicablePriceLists`, price-resolver.ts loop over `priceListsOf`
- F-471 · FIXED · serials-and-warranty.md · warranty.service.ts:registerWarranty :226-237 (unique violation reads the winner back)
- F-472 · FIXED · stock-movements.md · src/services/commerce/ops-alerts.service.ts:sweepLowStock (SQL `"tracks_quantity" = true`, also `retired_at IS NULL`)
- F-473 · FIXED · already right (item verified) · src/services/inventory/stock-adjust.service.ts:45-51, :83-85
- F-474 · FIXED · stock-movements.md · src/services/inventory/reason-admin.service.ts (create :96-98 409 `inventory.reason_key_taken`; delete :152-158 404/409)
- F-475 · PARTLY · stocktakes.md, stock-movements.md · stocktake.service.ts:completeStocktake (`details.lines`), stock-adjust.service.ts (`details.units`); left: `inventory.stocktake_line_not_in_count` in recordCount :198-203 still names no unit (stocktake-admin.service.ts:recordCountsForAdmin passes it through unchanged)
- F-476 · FIXED · stocktakes.md · stocktake.service.ts:openStocktake :97-114 (`inventory.stocktake_units_not_countable`, `details.productUnitIds`)
- F-477 · FIXED · stocktakes.md · stocktake.service.ts:countMoment (`inventory.stocktake_counted_at_out_of_range`); src/models/inventory/stocktake.schemas.ts
- F-478 · FIXED · variants-and-units.md · src/repositories/catalog/product-unit.repository.ts:ensureImplicitUnit (SAVEPOINT implicit_unit)
- F-479 · FIXED · variants-and-units.md · src/services/inventory/variant-admin.service.ts:createVariantWithin :257-269
- F-480 · FIXED · variants-and-units.md · variant-admin.service.ts:updateUnit :383-400 (FOR UPDATE, then checks, one transaction)
- F-481 · FIXED · campaigns.md (Seen 2, rows FIXED and PRICE_OVERRIDE, the map) · src/services/catalog/campaign.ts:reduce, applyCampaigns
- F-482 · PARTLY · campaigns.md (Seen 4, row "two campaigns of 60 %") · campaign.ts:reduce: the steps multiply and are clamped, so never past 100 % off; no ceiling on the sum (`campaigns_max_discount_percent` is asked only of each campaign at its write, campaign-admin.service.ts:166-171)
- F-483 · FIXED · campaigns.md (Seen 5, the per-cent currency row: 422 `currencyCode`: `campaign.currency_unknown`) · campaign-admin.service.ts:194-199
- F-484 · FIXED · carriers.md (Seen 5; J2 row "one change can be lost" corrected) · src/services/shipping/carrier.service.ts `updateCarrierAdmin` → `updateCarrierLocked`
- F-485 · FIXED · coupon-rulebooks.md (Seen 4, the map note, the J3 row on baskets, Order and time) · src/services/coupon/coupon-cart.service.ts:resolveRules (lapse after `reserve_ttl_hours`, 48 by default; `rulesBasis: fallback`; a desk draft has no end)
- F-486 · FIXED · coupons.md (Seen 6, J2 Result, the "rules, unpublished" row: the draft is replaced whole, also for a promotion of several codes) · src/repositories/coupon/coupon.repository.ts:updateCoupon
- F-487 · FIXED · coupons.md (Seen 7, J2 row: 404 `coupon.not_found`) · src/services/coupon/coupon-admin.service.ts:121-122
- F-488 · FIXED · coupons.md (Seen 8, the `COUNTRY` row, J1 Order and time on `WINDOW`) · src/services/coupon/rules/gates.ts:129 (WINDOW), 418-420 (COUNTRY)
- F-489 · FIXED · coupons.md (Seen 9 already right; the J2 row on a renamed code corrected: the code is found through the held use) · src/services/order/workflow/effects.ts:399-409
- F-490 · FIXED · customer-tax-and-vat-ids.md (line 7, J2 step 1, new J2 rows, Seen 4) · src/controllers/commerce/customer-tax.controller.ts:131-140
- F-491 · FIXED · customer-tax-and-vat-ids.md (line 28, J1 Result, the country row, Seen 5); tax-rates.md (J3 names `vat_id_country_mismatch`) · src/services/commerce/tax/treatment.ts:264-270
- F-492 · FIXED · delivery-windows-and-slots.md (Seen 2 given its source; J4 row "only endTime sent → 200" corrected to 422 `shipping.slot_invalid`, `endTime`: `shipping.slot_ends_before_start`) · shipping-admin.service.ts `updateShippingSlot` merges the stored start and end before `assertSlotValid`
- F-493 · FIXED · delivery-windows-and-slots.md (Seen 3; J1 row "notice larger than advance → 200" corrected to 422 `shipping.window_invalid`, `leadDays`: `shipping.window_never_opens`) · shipping-admin.service.ts `assertWindowValid`
- F-494 · FIXED · shipping-methods-and-offers.md (Found → Fixed; J4 rows and Order and time point to `GET /cart/shipping-quote`) · src/services/shipping/cart-quote.service.ts `quoteShippingForCart`; the public `/shipping/offers` is unchanged by design
- F-495 · FIXED · shipping-methods-and-offers.md (Found → Fixed; J3 rows "no method is allowed" corrected: a dead id is ignored, and a list with no live id opens every enabled method) · shipping.service.ts `liveAllowedMethodIds`, order-composition.ts `methodAllowed`
- F-496 · FIXED · shipping-methods-and-offers.md (Found → Fixed; J1 intro and step 3 tell `rulesPreview` and `replacesRunningFee`) · src/services/shipping/rate-preview.ts `previewRules`, shipping-admin.service.ts `getShippingMethod`
- F-497 · FIXED · shipping-methods-and-offers.md (Found → Fixed; J1 rows: an unknown key is 422 `shipping.rules_invalid`, `rules`: `shipping.rule_field_unknown`; a fraction or negative is `shipping.rule_field_not_whole`; J2 row for a stored list sent back) · src/services/shipping/rules/registry.ts `checkFields`. Left: a module rule with `fields: null` is not checked this way
- F-498 · FIXED · shipping-zones-and-rates.md (Found → Fixed; map, the J1 overlap row, J4 step 3 and the `zoneKey` sentence corrected) · shipping.service.ts `resolveShippingOffers`: `ratesByZone` over every matched zone, `rateFor`
- F-499 · FIXED · shipping-zones-and-rates.md (Found → Fixed; `_unverified_` taken out) · src/models/order/order.schemas.ts `addressSnapshotSchema.divisionId`, used by `draftOrderAddressBodySchema` and the post-sale correction
- F-500 · FIXED · already right (Seen 1 and the J1 row) · tax-admin.service.ts:createTaxClassForAdmin
- F-501 · PARTLY · tax-classes-and-zones.md (Seen 2, the second-default row, new race row, J2 rows) · src/repositories/commerce/tax.repository.ts:createTaxZone, updateTaxZone and the index `tax_zones_one_default`: at most one default holds; at least one does not (`isDefault: false` on the default zone leaves none, tax-admin.service.ts:updateTaxZoneForAdmin)
- F-502 · FIXED · tax-classes-and-zones.md (Seen 4, J1 zone race row now 409 `tax.zone_exists`) · tax-admin.service.ts:zoneWriteError. Left: a zone deleted between the look and the write of a change is still 500 (see New Found)
- F-503 · FIXED · tax-rates.md (Seen 1, J1 gap rows, J4 step 2 and its If-else) · src/repositories/commerce/tax.repository.ts:countSuccessorRates
- F-504 · FIXED · tax-rates.md (Seen 2, the filter row: 422 `tax.class_filter_unknown` / `tax.zone_filter_unknown`) · tax-admin.service.ts:listTaxRatesForAdmin
- F-505 · FIXED · tax-rates.md (Seen 3, the race row: 409 `tax.rate_overlap`) · tax-admin.service.ts:withTaxRatePairLocked in createTaxRateForAdmin and updateTaxRateForAdmin
- F-506 · FIXED · tax-rates.md (Seen 4, the `at` row: 400 `list.invalid_date`) · admin-tax.controller.ts:getTaxResolution (274-277)
- F-507 · FIXED · tax-rates.md (Seen 5, the `userId` row: 404 `user.not_found`) · admin-tax.controller.ts:getTaxResolution (278-282)
- F-508 · FIXED · already right · order-close-sweep.service.ts:runDueOrderCloses (reopens window)
- F-509 · FIXED · closing-and-reopening.md · order-close-sweep.service.ts:84-129
- F-510 · FIXED · closing-and-reopening.md · order-close.service.ts:closeOrder 102-110
- F-511 · FIXED · draft-delivery-and-finalising.md · finaliseDraftOrder → transition.service.ts:assertTransitionAllowed
- F-512 · FIXED · order-workflow.md · auto-transition.service.ts:runDueAutoTransitions (SCAN_LIMIT 2000), order-workflow.repository.ts:findOrdersDueForAutoTransition
- F-513 · FIXED · starting-a-draft.md · order-desk.service.ts:recomputeDraft 870-911 (`problems`); a 503 for a module off is still thrown
- F-514 · FIXED · starting-a-draft.md · resolveDraftLines takes the customer's userId
- F-515 · FIXED · starting-a-draft.md · createDraftOrder writes createdByAdminId (472); list DTO carries expiresAt (order.mappers.ts:56)
- F-516 · FIXED · working-an-order.md · order-admin.service.ts:describeOrderForAdmin 107-140
- F-517 · FIXED · working-an-order.md · orders.routes.ts:180-185 `freeToNameOthers: ["ownerId"]`
- F-518 · FIXED · own-orders.md · workflow/effects.ts formatAmountForMessage
- F-519 · FIXED · paying-an-order.md · payment-link.service.ts:246 order_ended
- F-520 · FIXED · return-desk.md, asking-for-a-return.md (J4) · claim-transition.service.ts:transitionClaim audit claim.moved
- F-521 · FIXED · return-desk.md · claim/default-process.ts guard.rejection_reason_given; effects.ts claim.move_rejection_reason_required
- F-522 · FIXED (already marked; checked) · checkout.md (Result, What else changes, item 5), terms-documents.md (guest row, acceptance), README.md · checkout.service.ts termsVersionId + recordAcceptanceIn
- F-523 · FIXED · membership-plans.md (J2, item 4) · src/services/membership/plan.service.ts:433-439, :525
- F-524 · FIXED · memberships-and-renewal.md (J5 row), membership-life.md, order-and-time.md · already-marked item
- F-525 · FIXED · memberships-and-renewal.md (J5 row) · already-marked item
- F-526 · FIXED · memberships-and-renewal.md (J2 row) · subscription.service.ts setAutoRenew (409 `membership.not_active`)
- F-527 · FIXED · notices-from-outside.md (J5 Order and time, item 6), order-and-time.md · src/services/notifications/receipts.service.ts:152-162
- F-528 · FIXED · payment-methods.md (J1 steps and row, J2 row, item 2) · payment-method.service.ts assertOfflineMatchesProvider (422 `payment.offline_provider_mismatch`)
- F-529 · FIXED · payment-methods.md · payment-method.service.ts normaliseCurrencyCodes (upper-cased; unknown → 422 `currency.not_found`)
- F-530 · FIXED · payment-methods.md (J3, items 4 and 9) · countTransactionsForMethod
- F-531 · FIXED · payment-review.md, paid-by-transfer.md · offline-payment.controller.ts:89-94, :118-123 (`changed`)
- F-532 · FIXED · payment-review.md (J3 row, item 4), paying-for-a-record.md · payment-settlement.service.ts settle (clears AMOUNT_MISMATCH_FLAG)
- F-533 · FIXED · top-up-products.md · wallet-top-up.service.ts assertCurrenciesExist; the credit's currency stays fixed by decision, the price's can change
- F-534 · FIXED · wallet-desk.md · wallet.service.ts:430-437
- F-535 · FIXED · wallet-desk.md · wallet.service.ts:417 (404 `user.not_found`)
- F-536 · FIXED · wallet-desk.md (map, J1), wallet-top-up-and-spending.md · wallet.controller.ts:134-136 (`provision: false`)
- F-537 · FIXED · approved-patterns.md (J2 row, item 3) · patterns/pattern-admin.service.ts unbindChannelPattern 409 notification.pattern_last_of_pattern_event
- F-538 · FIXED · approved-patterns.md, templates.md, events-and-routing.md · test-send.service.ts patternsForRoute
- F-539 · FIXED · broadcasts.md (map, J3 row, What else changes, item 2), README.md (states) · broadcasts/settle.ts BROADCAST_FAILED_EVENT; broadcast.repository.ts:169 cancel takes FAILED
- F-540 · FIXED · broadcasts.md (preconditions, J1 step 2, row, item 3) · broadcast.service.ts checkedClass, 422 broadcast.service_needs_confirmation
- F-541 · FIXED · broadcasts.md · broadcast.service.ts previewUnsubscribeUrl (sampleUnsubscribeUrlFor first)
- F-542 · FIXED · channels.md · channel-admin.service.ts testDestinationFor: only email needs an email
- F-543 · FIXED · channels.md, README.md · limits.ts effectiveLimitsFor reads limitKeyForKind first
- F-544 · FIXED · channels.md (J4 text, item 8) · channel-health.service.ts failureReasonOf
- F-545 · FIXED (already marked; checked) · already right · chat-bot-admin.service.ts retryChatBotUpdate / settle
- F-546 · FIXED (already marked; checked) · README.md (chat-bot update states) · UNHANDLED status
- F-547 · FIXED (already marked; checked) · already right · chat-bots/webhook-registration.ts stores then restores; 502 chat_bots.webhook.refused
- F-548 · FIXED · delivery-log-and-tracking.md · notify.ts skip names userId and transportTypeForKind
- F-549 · FIXED · delivery-log-and-tracking.md, README.md · receipt-poll.service.ts callback receipts aged to unknown
- F-550 · FIXED · events-and-routing.md · event-admin.service.ts 422 route_order_duplicate_step, 409 route_changed_concurrently
- F-551 · FIXED · events-and-routing.md · event-admin.service.ts templateRefusal 422 notification.test_template_refused
- F-552 · PARTLY · events-and-routing.md · only mandatory groups are guarded (assertMandatoryEventStaysOn, event_last_route_cannot_switch_off); other events and routes still switch off unguarded
- F-553 · FIXED · inbox.md · user-notification.repository.ts markNotificationsRead: ids undefined = all, [] = none
- F-554 · FIXED · preferences-and-opt-out.md · notification-preferences.controller.ts patchMyNotificationPreferences, one transaction
- F-555 · OPEN · preferences-and-opt-out.md (F-number and place added) · src/routes/notifications/opt-out.routes.ts:16 still GET
- F-556 · FIXED · preferences-and-opt-out.md · notification-preferences.service.ts silencedByBag
- F-557 · FIXED · push-devices.md · notification.repository.ts upsertPushSubscription writes label only when sent
- F-558 · FIXED · templates.md (J3, item 3) · template-admin.service.ts reset uses defaultsByKind
- F-559 · FIXED · templates.md · template-admin.service.ts 422 notification.template_needs_unsubscribe
- F-560 · FIXED · templates.md · template-admin.service.ts 422 notification.template_audience_not_of_event
- F-561 · FIXED · case-desk.md (What else changes; item 2), own-cases.md (J2 step 2) · notifications/events/case.events.ts variables include `note`; case-admin.service.ts passes it
- F-562 · FIXED · case-documents.md (map, J1 row, What else changes, item 2) · case-document.service.ts:redeemDownloadToken, verdict before consume and audit
- F-563 · FIXED · case-documents.md (prerequisites, J2 row, item 3) · routes/admin/cases.routes.ts download-token `can_edit`
- F-564 · FIXED · export-schedules.md (J1 row now 400; item 2) · models/export/export.schemas.ts:560-565 if/then required
- F-565 · FIXED · export-schedules.md (new J2 row; item 4) · export/schedule.service.ts:427 releaseExportRun
- F-566 · FIXED · export-schedules.md (J3 row; item 5) · schedule.service.ts:requireOwnExportSchedule uses scheduleOrgScope; writes stay own-org (requireOwnExportScheduleToWrite)
- F-567 · PARTLY (exports fixed; an import's apply is not reached, see New Found) · exporting-a-list.md (map, J2 row, J3 row, item 3), imports.md (apply row, item 13), README.md · services/export/stuck-transfers.ts, transfer-run.worker.ts:92; see new Found below
- F-568 · FIXED · reading-reports.md (rows, item 2) · reports/report.service.ts:resolveWindow civilDayKey(now, timeZone)
- F-569 · FIXED · reading-reports.md (J3 row, item 5) · report.controller.ts:cellValue "" → null
- F-570 · FIXED · report-annotations.md (J1 rows now 422 by key; item 1) · reports/annotations.ts:assertPeriod
- F-571 · DELIBERATE · report-annotations.md (item 2) · annotations.ts:74 reportPeriodScope, its comment records the reason; "nobody is told" left open
- F-572 · FIXED · report-annotations.md (map, J2 row, audit, item 4) · annotations.ts:deleteReportAnnotation, audit `report_annotation.delete`
- F-573 · FIXED · report-schedules.md (map, The band, item 3) · reports/schedule.service.ts:831-882 `report_schedule.recovered`
- F-574 · FIXED · authenticator-and-recovery.md (item 4) · two-factor.service.ts:getTwoFactorStatus countActiveRecoveryCodes
- F-575 · FIXED · authenticator-and-recovery.md (item 7) · regenerate doc :10 and GET 2fa doc :11 now tell the repair; left: docs/endpoints/scenarios/account-security/GET_me_security_2fa.md:46 and :72 still say "three fields" / "three scalars" · completed by this pull request: GET_me_security_2fa.md now says five fields
- F-576 · FIXED · passkeys.md (item 8) · POST_me_security_webauthn_register_verify.md:12, DELETE_me_security_webauthn_id.md:44 say "#856, repaired"
- F-577 · FIXED · second-step.md (item 7) · docs/endpoints/scenarios/auth/POST_auth_2fa.md:12, :48 say single-use
- F-578 · FIXED · sessions.md (item 10) · DELETE_me_security_sessions_id.md:10 fixed; left: POST_me_security_sessions_revoke-others.md:10 and :46-49 still say a revoked device can call it for its token's life · completed by this pull request: POST_me_security_sessions_revoke-others.md now says a revoked session is refused
- F-579 · FIXED · signing-in.md (item 9) · src/routes/auth/auth.routes.ts:404 lists five statuses
- F-580 · FIXED · signing-in.md (item 13) · docs/endpoints/scenarios/auth/POST_auth_password.md:14 "#841, repaired"
- F-581 · FIXED · signing-in.md (item 14) · POST_auth_otp_verify.md:14, POST_auth_google.md:64-69
- F-582 · FIXED · 02-people/create-and-correct-an-account.md · PATCH_admin_users_id_email.md describes the repair
- F-583 · FIXED · 02-people/find-and-open-a-person.md · GET_admin_users_export.md notes, S3/S6
- F-584 · FIXED · 02-people/my-home.md · GET_me_onboarding.md S11
- F-585 · FIXED · already right · profile.routes.ts description
- F-586 · FIXED · 02-people/profile-fields.md · definitions.service.ts:enableUnique
- F-587 · FIXED · 02-people/support-visits.md · support-visit.service.ts:recordingOf
- F-588 · FIXED · bulk-actions.md (J1 row, item 3) · bulk.service.ts:244 `admin.bulk_label.<resource>.<action>`
- F-589 · FIXED · labels.md (item 3) · labels.routes.ts POST declares 404
- F-590 · FIXED · organization-members-and-invitations.md (item 7) · routes/account/me-organizations.routes.ts:41 description and :61
- F-591 · FIXED · timeline.md (item 3) · docs/endpoints/scenarios/admin-timeline/POST_admin_timeline_nodes_nodeId_confirm.md:11, :57-77
- F-592 · FIXED · timeline.md (J2 result and row, item 4) · timeline.service.ts:436-443 `getDefaultLocale`
- F-593 · FIXED · assist.md · docs/endpoints/scenarios/admin-assist/ (now tell #1001, #1000)
- F-594 · FIXED · dashboard.md · models/dashboard/dashboard.schemas.ts:116
- F-595 · FIXED · glossary-and-memory.md · GET_admin_i18n_translation-memory_savings.md
- F-596 · FIXED · glossary-and-memory.md · POST_admin_i18n_glossary_import.md:53-59
- F-597 · FIXED · panel-shell.md · admin-search/cases.search.ts:40 (status alone when there is no e-mail); the comment at :7 now says "anywhere", matching `contains`
- F-598 · FIXED · settings.md · PATCH_admin_settings_key.md:25, :50
- F-599 · FIXED · site-bootstrap.md · docs/endpoints/scenarios/config/GET_config.md:28
- F-600 · FIXED · content-fields.md · docs/endpoints/scenarios/admin-content/PATCH_admin_content_fields_id.md:65 tells the widenings
- F-601 · FIXED · content-types.md · attach and create scenarios corrected; PATCH_admin_content_types_id.md:46 still says 400 without fields · completed by this pull request: PATCH_admin_content_types_id.md now says 422 with details.fields
- F-602 · FIXED · layout-templates.md · layout-template.service.ts:requireApplicableType 422 layout.not_enabled
- F-603 · FIXED · layout-templates.md · POST/PATCH_admin_layout_templates*.md say 422; GET_admin_layout_templates_id.md says capture carries structure only
- F-604 · FIXED · sale-rules.md · admin.service.ts isDeepStrictEqual in save and preview
- F-605 · FIXED · sale-rules.md · sale-rules/resolve.ts:forReader hides legacy keys without settings:manage
- F-606 · FIXED · sale-rules.md · admin-sale-rules.controller.ts:putSaleRules targetId typeId
- F-607 · FIXED · spec-forms.md · GET_admin_spec-forms.md:46 corrected; PATCH_admin_spec-forms_id_groups_groupId_keys_reorder.md:10 note still says a group's PATCH does not answer real keys · completed by this pull request: the keys-reorder note now says a group's PATCH answers real keys
- F-608 · FIXED · spec-groups-and-keys.md · spec-admin.service.ts:translateSpecGroupForAdmin answers real keys
- F-609 · FIXED · spec-groups-and-keys.md · spec.schemas.ts specKeySchema fieldSetKey; update takes it
- F-610 · FIXED (already marked; checked) · already right · entry-term.service.ts term.not_found / term.of_another_taxonomy keys
- F-611 · FIXED · terms.md · term-admin.service.ts termWithChildren on update/translate
- F-612 · REFUTED (by this pull request, after the reader called it OPEN) · terms.md item 5 · `listTerms` orders by depth, sortOrder, createdAt, and the stable sort keeps it
- F-613 · FIXED · album-downloads.md (item 3) · album.routes.ts:75-83
- F-614 · FIXED · comments-and-reviews.md (J3 row) · ugc-post.service.ts:198-213
- F-615 · FIXED · publishing-and-scheduling.md (item 6, F-number added) · content-entries.routes.ts:290
- F-616 · FIXED · publishing-and-scheduling.md (item 7, F-number added) · reference.service.ts `reference.publish_unpublished_refs`; entry-term.service.ts:106 `term.invalid_terms`
- F-617 · FIXED · reading-the-site.md (item 9) · docs/endpoints/scenarios/content/GET_content_typeKey_slug_case-form.md S3 now says 404
- F-618 · OPEN · versions-trash-and-restore.md (item 7: F-number added, place updated; the J2 row keeps 404) · entry-admin.service.ts:888 comment vs `reparentChildrenToGrandparent` → `loadNode` (entry-hierarchy.service.ts:72-84, `deletedAt: null`), which throws 404 `entry.not_found` on the second delete
- F-619 · FIXED · link-checks.md (J2 step 2, item 4) · admin-link-check.controller.ts `COVERAGE_KEY`; modules/content/messages/{en,fa}/links.ts `link_check.coverage`
- F-620 · FIXED · menu-items.md (J3 What else changes, item 2) · admin-menu.controller.ts `patchReorder` (target type menu, `parentId`, `orderedItemIds`)
- F-621 · FIXED · menus.md (J3 What else changes, item 2) · admin-menu.controller.ts `deleteMenuHandler` (`slug`, `name`)
- F-622 · FIXED · seo-and-sitemap.md (J3 row, item 7) · sitemap/render.ts:143 (canonical `/seo/sitemap.html` from paths.ts), `withDocumentLanguage`; sitemap-documents.routes.ts:97
- F-623 · FIXED · answering-a-form.md (J1 row, item 1) · validation.ts:70 locale; form-submission.service.ts:191
- F-623 · FIXED · answering-a-form.md (J1 row, item 1) · validation.ts:70 locale; form-submission.service.ts:191
- F-624 · FIXED · answering-a-form.md (J1 row, item 2) · form-submission.service.ts `plausibleSubmissionId`
- F-624 · FIXED · answering-a-form.md (J1 row, item 2) · form-submission.service.ts `plausibleSubmissionId`
- F-625 · FIXED · searching-and-saving.md (Who, item 7) · term-path.ts; search.repository.ts `termPathSql`; setting `term_path_pattern`
- F-625 · FIXED · searching-and-saving.md (Who, item 7) · term-path.ts; search.repository.ts `termPathSql`; setting `term_path_pattern`
- F-626 · OPEN · submissions-inbox.md (item 4, F-number added, place updated) · form-submission-admin.service.ts:298; notifications/events/form.events.ts:39 `<p>{{replyBody}}</p>`
- F-626 · OPEN · submissions-inbox.md (item 4, F-number added, place updated) · form-submission-admin.service.ts:298; notifications/events/form.events.ts:39 `<p>{{replyBody}}</p>`
- F-627 · FIXED · back-in-stock-waitlist.md · waitlist.ts:103-111 (the comment now says a variant is joined by its own unit id)
- F-628 · FIXED · currencies-and-rates.md · docs/endpoints/scenarios/admin-currencies/POST_admin_currencies_code_rates.md lines 37-70 now tell the threshold and `rateUsedAt`
- F-629 · FIXED · currencies-and-rates.md (J2 What else changes) · admin-currency.controller.ts `patchCurrency` `changedFields(before, currency, CHANGE_TRACKED)`
- F-630 · FIXED · granted-memberships.md · scenario POST_admin_commerce_customers_userId_memberships.md lines 27-28, S8 now say 409 `membership.already_active_in_category`
- F-631 · FIXED · price-lists.md (J1/J2 What else changes) · customer-groups.routes.ts: `AuditTargetType.PriceList` ("price_list"), delete metadata `{ key, deleted, prices }`
- F-632 · FIXED · serials-and-warranty.md · docs/endpoints/scenarios/admin-inventory/GET_admin_inventory_items_serial.md (S7 narrows), docs/endpoints/scenarios/inventory/GET_inventory_verify_serial.md (storefront's organisation) · sibling scenario sentences corrected by this pull request after the audit
- F-633 · FIXED · serials-and-warranty.md · GET_inventory_verify_serial.md "A serial whose product is gone is a 200 without the title (F-633)"
- F-634 · FIXED · variants-and-units.md · POST_admin_inventory_products_entryId_units.md and PATCH_admin_inventory_units_id.md now name both grants; src/services/authz/legacy-aliases.ts:436 · sibling scenario sentences corrected by this pull request after the audit
- F-635 · FIXED · coupons.md (Seen 4, the `MIN_TOTAL` row); coupon-rulebooks.md (J2 row on the reason's language) · src/services/coupon/reason-params.ts (`Money.format` with the default locale), called from coupon-cart.service.ts and rulebook-admin.service.ts
- F-636 · FIXED · delivery-windows-and-slots.md (Seen 5 given its source; J1 row names the field keys) · shipping-admin.service.ts `assertWindowValid` and `assertSlotValid`: the fields hold message keys
- F-637 · FIXED · already right · order-edit.service.ts:notifyEdited (locale, changeId)
- F-638 · FIXED · order-workflow.md · docs/order-workflow.md section "The draft state"
- F-639 · FIXED · taking-the-money.md, draft-delivery-and-finalising.md · order-payment-record.service.ts:197-206
- F-640 · FIXED · working-an-order.md · docs/endpoints/scenarios/admin-orders/PATCH_admin_orders_id_status.md · sibling scenario sentences corrected by this pull request after the audit
- F-641 · FIXED · working-an-order.md, closing-and-reopening.md · admin-order.controller.ts reach(...) per route (orders.edit, orders.process)
- F-642 · FIXED · asking-for-a-return.md (J2 and item 3) · order-cancel.service.ts withdrawal.note_* catalogue keys
- F-643 · FIXED · codes-in-the-cart.md · docs/endpoints/scenarios/cart/POST_cart_coupon.md:22 says the coupons switch gates it
- F-644 · FIXED · already right
- F-645 · OPEN · own-wallets.md (F-number added) · src/models/wallet/wallet.schemas.ts:53
- F-646 · FIXED · topping-up.md (item 10), wallet-top-up-and-spending.md, bank-gateways.md (J2 row also claimed a frozen wallet refuses) · docs/payments.md:295 names only the ceiling; docs/wallet.md:358 says a frozen wallet still receives
- F-647 · FIXED · channels.md · notification-channels.routes.ts:135 summary reworded
- F-648 · FIXED · events-and-routing.md · event-admin.service.ts test_event_disabled key
- F-649 · FIXED · events-and-routing.md · admin-notification-event.controller.ts patchEvent audit {before, after}
- F-650 · FIXED · reminders.md (J3 Result, item 7) · reminders/scanners.ts membership uselessAfter; scheduler.ts:241 skips
- F-651 · FIXED · templates.md · test-send.service.ts skip uses transportTypeForKind
- F-652 · REFUTED (by this pull request, after the reader called it OPEN) · case-documents.md item 5 · 413 is the multipart ceiling, 415 a body that is not multipart (errorHandler.plugin.ts); the policy refusal is 422
- F-653 · FIXED · reading-the-site.md (J5 row) · content-breadcrumb.service.ts:44, 70 `entryReaderCheck`
- F-654 · FIXED · searching-and-saving.md (Who, J1 row, Order and time, item 1) · search.repository.ts `content_public_search_data`
- F-654 · FIXED · searching-and-saving.md (Who, J1 row, Order and time, item 1) · search.repository.ts `content_public_search_data`

### Open and partly fixed

The 12 open and 29 partly fixed findings. "Tracked by" names an open issue that lists the finding; "none yet"
means only closed issues name it, or none does.

| Finding | Severity | State  | What is left                                                                                                                            | Tracked by                                                      |
| ------- | -------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| F-026   | S1       | Partly | A membership role change and an invitation's role compare levels only.                                                                  | none yet                                                        |
| F-029   | S1       | Partly | A membership whose end date is still to come counts as an administrator, so an organisation can run out of administrators by the clock. | none yet                                                        |
| F-043   | S1       | Partly | The sale-rules preview ignores `enabled`.                                                                                               | [#22](https://github.com/quarkinocom/quarkino-core/issues/22)   |
| F-066   | S1       | Open   | A profile field meant for operators is sent to the person.                                                                              | none yet                                                        |
| F-067   | S1       | Partly | An entry's threads and reviews serve a deactivated account's posts.                                                                     | none yet                                                        |
| F-068   | S1       | Partly | A phone changed by support takes effect at once, with no code, and is not in the activity feed.                                         | none yet                                                        |
| F-069   | S1       | Partly | The customer import writes a new phone and keeps the old verified mark.                                                                 | none yet                                                        |
| F-080   | S1       | Partly | The report run keeps a fixed reason on purpose; the CSV is metered.                                                                     | none yet                                                        |
| F-090   | S2       | Partly | Finalising a draft does not ask whether it still holds its pieces.                                                                      | [#22](https://github.com/quarkinocom/quarkino-core/issues/22)   |
| F-099   | S2       | Partly | A `PENDING` refund attempt left by a dead process does not hold the order.                                                              | none yet                                                        |
| F-109   | S2       | Partly | Recording a payment again without a key is 409 and leaves the order unpaid.                                                             | none yet                                                        |
| F-148   | S2       | Partly | A price list in another currency is never reached.                                                                                      | none yet                                                        |
| F-165   | S2       | Partly | The payer's second proof clears the half it leaves out.                                                                                 | none yet                                                        |
| F-169   | S2       | Partly | A `PENDING` online incoming attempt can still be confirmed by hand.                                                                     | none yet                                                        |
| F-187   | S2       | Partly | An accepted assist answer on a published entry does not unpublish it.                                                                   | none yet                                                        |
| F-205   | S3       | Open   | An account without an email cannot check out.                                                                                           | [#162](https://github.com/quarkinocom/quarkino-core/issues/162) |
| F-218   | S3       | Partly | Asking again without leaving the waitlist writes nothing; the rest is by design.                                                        | none yet                                                        |
| F-239   | S3       | Partly | An event test sends SMS, push and inbox to the operator's email.                                                                        | none yet                                                        |
| F-302   | S4       | Partly | Open invitations naming a deleted role are not counted and lose the role.                                                               | none yet                                                        |
| F-308   | S4       | Open   | Starring a `ROLE` view clears the star of every co-holder's view.                                                                       | [#22](https://github.com/quarkinocom/quarkino-core/issues/22)   |
| F-328   | S4       | Open   | A realtime ticket is spent before the checks that can still refuse, so a retry needs a new ticket.                                      | [#22](https://github.com/quarkinocom/quarkino-core/issues/22)   |
| F-336   | S4       | Partly | A rejected translation stays at the top of the queue.                                                                                   | none yet                                                        |
| F-374   | S4       | Partly | A block has no version, change record or rollback; kept on purpose.                                                                     | none yet                                                        |
| F-376   | S4       | Partly | Guests are outside the one-review-per-account index.                                                                                    | none yet                                                        |
| F-398   | S4       | Partly | The audit records how many blocks were destroyed, not their data.                                                                       | none yet                                                        |
| F-419   | S4       | Partly | A short link to a composed page goes to the short path.                                                                                 | none yet                                                        |
| F-420   | S4       | Open   | Canonical and sitemap are not narrowed to the storefront's organisation.                                                                | [#22](https://github.com/quarkinocom/quarkino-core/issues/22)   |
| F-421   | S4       | Open   | `/seo/site` reads the instance's settings while the address is the organisation's.                                                      | [#22](https://github.com/quarkinocom/quarkino-core/issues/22)   |
| F-444   | S4       | Partly | The date rules drop saved articles after paging, so `total` counts them and a page can be short.                                        | none yet                                                        |
| F-454   | S4       | Open   | A `GET` on the waitlist still changes state (mail scanners follow it); a POST twin exists.                                              | [#162](https://github.com/quarkinocom/quarkino-core/issues/162) |
| F-457   | S4       | Open   | Catalogue price filters still read `price_cents`; deferred past 1.0.                                                                    | [#162](https://github.com/quarkinocom/quarkino-core/issues/162) |
| F-458   | S4       | Partly | The sale window opens a product when any unit is open; there is no per-variant window.                                                  | none yet                                                        |
| F-475   | S4       | Partly | `inventory.stocktake_line_not_in_count` names no unit.                                                                                  | none yet                                                        |
| F-482   | S4       | Partly | Campaign discounts have no ceiling on their sum (each step is clamped).                                                                 | none yet                                                        |
| F-501   | S4       | Partly | Unsetting the default tax zone leaves none.                                                                                             | none yet                                                        |
| F-552   | S4       | Partly | Only mandatory events are guarded against losing their last route.                                                                      | none yet                                                        |
| F-555   | S4       | Open   | The notification opt-out still acts on GET.                                                                                             | [#162](https://github.com/quarkinocom/quarkino-core/issues/162) |
| F-567   | S4       | Partly | An import's apply is not reached by the stuck-transfer sweep.                                                                           | none yet                                                        |
| F-618   | S5       | Open   | A second delete of an entry is 404, while the code comment calls it idempotent.                                                         | [#22](https://github.com/quarkinocom/quarkino-core/issues/22)   |
| F-626   | S5       | Open   | The line breaks of a reply collapse: the body goes into the mail as escaped text in one `<p>`.                                          | none yet                                                        |
| F-645   | S5       | Open   | A customer is shown `drifted` and `driftMinor`, the instance's internal alarm.                                                          | [#22](https://github.com/quarkinocom/quarkino-core/issues/22)   |

## The panel's screens

- **my-account**: the operator's own email in two phases (`pendingEmail`, `pendingEmailExpiresAt`; F-004); `twoFactor.enabled` for passkey-only, `twoFactor.hasPasskey`, step-up by passkey (`/me/security/step-up/options` + `webauthn`). (#127, #172)
- **shell**: navigation `hidden` list to offer hidden items again. (Jobs/settings lane F-228)
- **saved-views**: named-shape query validation (422 `saved_view.filter_unknown`/`filter_invalid`), `?withCounts=true` and its null cases. (#147)
- **record-kit**: history restore 403/409 `history.value_no_longer_valid` (#5 F-035); labels on a record (`GET /admin/labels/records/…`, `canApply`, `displayName`), `?label=` on lists and `labels` on details, kept-for-others labels listed disabled (403 `label.not_yours_to_use`), `PATCH /admin/labels/{id}` rename/translations; `POST /admin/timeline/…/nodes`, 409 `timeline.already_confirmed`; remark delete takes its answers. (#133, F-230, F-231, F-311, remarks decision)
- **form-kit**: `GET /admin/field-metadata/option-sources`; model vendors `/admin/automation/providers` (settings.*, instance-only 403 `automation.providers_are_the_instances`, write-only credentials); `suggestion-quality`; 502 `automation.provider_failed`. (#146, F-226, F-261, F-313)
- **dashboard**: sales widgets `unit: minor_units` + `currency`, `orders.recent` currency, empty layout stays empty. (#134, F-315)
- **settings**: send `version`; 422 `settings.group_cannot_change` on a foreign `group` and 422 `settings.key_belongs_to_its_group` (both in `src/services/settings/settings.service.ts`); `i18n_active_locales` validation. (#95, F-330–F-332)
- **features**: refused rows carry `errorKey` + `details`. (F-317)
- **roles**: moved grants keep their end date, lapsed not moved, handing out a role 403 on a capability the actor lacks or rank (#5 F-025–F-033); system role `level`/`sortOrder`/grants 409 `role.system_role_edit_would_be_undone`; delete with `reassignTo`. (F-303, F-302)
- **notifications**: channel test goes to the operator's address for the kind, 400 `notification.test_send_*` (F-239); build channel form from `GET /admin/notifications/providers/` (typed `configFields`, `patternMessageKey`, `scopesSecret`, null clears, `limits`, `health.lastError` is a key); templates' `variableInfo`, audience/unsubscribe 422s, reset by kind; mandatory-event/last-route/last-pattern 409s, step 422/409, test 422; chat bots: webhook 502 `chat_bots.webhook.refused`, statuses `UNHANDLED`/`SETTLED`, Retry/Settle (`notifications.edit`, 409 otherwise). (#135, #146, #155, #172, #16 round 2; `src/routes/admin/chat-bots.routes.ts`)
- **security**: IP-block address 422 on `address`, double lift 200+409. (F-265, F-266)
- **documents**: version `id` = order `agreedTerms.versionId`; setting `checkout_terms_document`. (F-522)
- **profile-fields**: text `config.pattern`, 422 `profile_field.pattern_invalid`, 409 `existing_values_collide`. (#146, F-586)
- **upload-policies**: rendition `fit`/`format`; private policy on a public location refused. (#145, storage part 1)
- **storage**: **fixed a wrong claim**: "Remove the source's copies" is allowed on any ENDED migration (`COMPLETED`, `FAILED`, `CANCELLED`), not dry run, not already asked — `ENDED` in `src/services/storage/storage-migration.service.ts:239`; was "only COMPLETED". Read the whole of `requestSourceDeletion` (also 409 `storage.migration_unrecorded` there) and journey J4. Added the start's 409s (in_progress, same_store, private_to_public, unrecorded, activate_not_active, activate_public; all thrown in `storage-migration.service.ts`), `dryRun` drops `activate`, the history list, cancel 409 `storage.migration_not_running`, "failed on a row did not activate / activated-then-failed has switched, read `activeLocation`", `…source_deletion_requested`, what `source_in_use` covers; from `storage-locations.md` J2–J5: `storage.credentials_pair`, `…location_receives_private_files`, `…location_in_use`, `…location_holds_objects`, `…private_location_public` (incl. null while active is public), `…window_location_invalid`, `…mirror_public`, mirror copies nothing written before. (storage parts 2 & 4)
- **currencies**: default must be active (422 on `isDefault`), 409 `currency.already_exists`, rate validation. (F-459, F-460, F-149)
- **divisions**: 409 `geo.named_by_shipping_zone`, 409 `geo.sibling_name_taken`, partial reorder. (F-321–F-323)
- **payment-methods**: build the form from `providers[]` descriptors (`labelKey`, `localizedLabel`, `credentialFields`, `settingFields` with `type`); method `credentialFields` names held credentials, `""` keeps; 422 `validation.credential_in_plaintext_settings`; method missing a required field is saved but not offered to payers → mark "incomplete" (`isMethodConfigured`, `src/services/payments/method-credentials.ts`); 422 `payment.offline_provider_mismatch` and on `currencyCodes`; redirect gateways do not refund (`payment_gateway.refund_not_supported`), order `refundSupported: false`. No gateway or bank named. (#157 ×4, F-528/F-529)
- **shipping**: 409 `shipping.method_booked`/`slot_booked` (#12); descriptors (`currency: "order"`, `list`, carrier `configFields`, `lists`), rule-field 422s, carrier settings allow-list, get by id with `uses` and `rulesPreview`, rates `methodId`/`zoneId`, slot `weekdays` vs window `closedWeekdays`. (#94, #145, F-496, F-497)
- **tax**: 422/409 `tax.class_still_charges` for ZERO/EXEMPT classes (#12 part 2); removed "Gap D7"; class retire (`isActive`, 409 `tax.default_class_required`, 422 `tax.class_inactive` on `tax_class`), class delete (409 `tax.class_in_use`), rate delete, `tax.rate_overlap`, zone writes and rate delete instance-only (verified in `tax-admin.service.ts`: rate _writes_ are not instance-only, only the delete), exemption needs `users.tax_confirm.create`, rates filter 422. ("The panel's owed items" #20, #12 round 2)
- **order-workflow**: offer only the read's `effects`; 422 `order_workflow.unknown_event`. (F-201)
- **links**: short link expiry 422, QR needs a live target. (F-424–F-426)
- **instance**: Purge now (`POST /admin/retention/purge`: `settings:manage`, fresh step-up, instance operator, response `rows`/`totalDeleted`, 409 `retention.purge_running`); queues 503 `system.queues_unavailable`. (#134, F-329; `src/routes/admin/retention.routes.ts`)
- **content-types**: send `version`; `config.optionsFrom` from option sources; sale rules only through their endpoint (422 `content.sale_rules_have_their_own_endpoint`, null inherits, 403 `sale_rules.panel_forbidden`); 422 `content.field_reference_unknown`, 409 `content.field_referenced_by_type`, 409 `content.type_in_use` (`templates`); `fieldSetKey`. (#95, #146, #5 F-041–F-046, #13 round 2)
- **taxonomies**: 409 `taxonomy.in_use`; instance-wide writes 403 `…_are_the_instances` for vocabularies, spec forms, layout templates, sale rules, form questions. (#13 round 2, #5 F-041)
- **spec-forms**: read carries `translations` and `optionLabels`; 400 `spec.group_requires_subfield`; `fieldSetKey`. (#135, #13 round 2)
- **layout-templates**: 409 `layout.template_key_taken`, 422 `layout.not_enabled`. (#13 round 2)
- **users**: phone change clears verification, mails, 429 past six an hour (#6); remove lost second factor (`DELETE …/second-factor`, `second_factor_reset:manage`, fresh step-up, 403 cases, `changed: false`); 410 `user.merged` + `mergedIntoId`; 409 `impersonation.subject_disabled`; export takes list filters; 409 `profile_field.value_taken`, 422 `locale.not_enabled`. (F-277, F-284, F-295, F-285, F-281/F-283)
- **customer-groups**: group and price list by id; price-list delete 409 `price_list.has_prices` then `?force=true`; group 409 `customer_group.in_use`; allowance usage route. (#129, F-150, F-464, F-151)
- **entries**: specs 404 when feature off, `version`, refusals (`locale.not_enabled`, `entry.schedule_already_published`, `entry.shared_field_value_taken`, retired tax class), `?label=`, `?isTemplate=`. (#14 round 2, #95, #20 tax)
- **media**: private-link body `variant` (default `original`) and 201 shape `{ url, expiresAt, expiresInSeconds, variant }` (`src/models/media/media.schemas.ts:340`, `private-files.md` J1); a file still scanning or quarantined gets a link that 404s and the asset read says nothing (`Asset` has no scan field). Permission corrected to `private_links.create` (from capability `media:private_link`; `src/routes/admin/media.routes.ts:51`); TTL setting; 404 for unreachable file; 409 keys split by case (`media.private_link_public_file`, `…_case_document`, `…_opened_elsewhere`, from `src/services/media/private-link.service.ts`); focal 409 `media.asset_moving`; variant `format`. (storage parts 3 & 4, #145)
- **translation**: estimate `calls`, 422 `automation.run_exceeds_hourly_limit`, 400 `automation.disabled`, review approve `version` 409, reject `reason`, glossary target locale 422. D14 kept (still open in #20). (automation lane F-319–F-336)
- **orders**: desk payment refusals (409 `order_payment.order_draft|order_ended|order_closed|key_reused`, 422 `effectiveAt`, a key per attempt; #9 F-107–F-112), 409 `refund_resolution.attempt_unanswered`, `couponsDropped`, 409 `order_desk.finalise_required` (#10 F-116–F-122); `availableMoves`, `payment`, `order.customerUserId`, `agreedTerms`, `order.refundSupported` (verified in `src/models/order/order.schemas.ts`); `expectedState` 409; cancel needs `reason`; 409 `order_close.already_closed`; money returned by hand (`POST …/payments/returns`) and 422 `order.refund_return_by_hand_first`; desk payment 409/422; payment link on draft 409; drafts `createdBy`, `problems`, 409 `order_desk.edit_draft`, 409 `order_desk.version_stale`; which writes take `Idempotency-Key`. (#9/#10/#59, F-510–F-517, F-639, #132, #172)
- **transactions**: 409 `payment.outgoing_not_confirmable`, reject reason in `reason` not `bankRef`; `orderId`/`relatedId` filters, receipt reads audited, `opsFlag: payments.charge_reused`. (#131, storage part 3, #157)
- **reservations**: `quantity`, 409 `order_desk.hold_not_active`/`hold_ends_with_order` (#8 F-092, F-214); missing `If-Match` on convert is 422 `order_desk.version_required`; `Idempotency-Key` on extend/convert. (#132, #172)
- **claims**: D6 reworded to what is left (no route reads or edits the flow; the panel cannot list a claim's moves); `currency`, `customerUserId`; rejection needs a reason (422); `Idempotency-Key` on decide/transition; `claim.moved` audit; opening refusals `claim.quantity_exceeds_unclaimed`, `claim.order_not_paid`, `claim.not_eligible`; finalisation 409 `refund_resolution.attempt_in_flight`. (#130, F-520, F-521, #172, F-099/F-100/F-126/F-127, F-096–F-098)
- **inventory**: serial read's cost behind `inventory_cost.view`, 409 `inventory.serial_in_several_organizations` (#5 F-073); unit ledger read, stock locations, transfers (`inventory.config`, 422s, `Idempotency-Key`), document-written reasons out of the picker, warranty read, stocktake 409/422/`countedAt`/`details.lines`. (#132, #172, F-094, F-473–F-477; OpenAPI descriptions)
- **coupons**: build the rule editor from `GET /admin/coupons/rule-types` (field names checked in the response schema: `labelKey`, `descriptionKey`, `kind`, `legacy`, `settings[]`), minor units, scope = entry ids, allow-list = user ids via `?ids=`, legacy rules. (#144)
- **campaigns**: read by id; 422 `campaign.currency_unknown` on `currencyCode`. (#129, F-483)
- **membership-plans**: `renewals`; pointer to the usage route. (F-159, F-151)
- **wallets**: `Idempotency-Key` header vs body, 422 `wallet.idempotency_key_mismatch`; create 200/201/409; customer list not provisioned. (#132, F-534–F-536)
- **submissions**: `file` on FILE answers, `GET …/files/{assetId}`; `formSlug` 404. (F-222, F-449)
- **forms**: `honeypotKey` named after a question 422 (F-191); `GET /admin/form-fields/{id}/forms` before change/delete; 409 `form.field_key_in_use`, 409 `form.form_has_submissions`; writes audited. (#135, F-192, F-193, #20 form audit rows)
- **newsletter**: export needs `newsletter.export`, `newsletter:view` reads the list (#6 F-065); removed "Gap D7"; subscriber read by id; export is `text/csv`; still no unsubscribe-on-behalf or removal (no route exists). (#20, #128)
- **cases**: `GET /admin/cases/documents` with `status`; download token needs `cases.edit`; infected 404; `ownerUserId`. (F-246, #129, #130, F-562, F-563)
- **ugc**: 409 `ugc.author_kept_private`, `authorPrivate` (#6); approval settles reports (`reports[].resolvedAt`, `reportCount`). (F-437)
- **broadcasts**: send 503 `broadcast.queue_unavailable`, back to draft (F-238); `class` default, `confirmService` 422, cancel a FAILED broadcast. (F-540, F-541)
- **reports**: CSV metered 429 `report.csv_too_often`, recipient 400 `report_schedule.recipient_not_permitted` (#7 F-080–F-082); 422 `report.window_reversed`; schedule `lastRun`. (#134)
- **exports**: `GET /admin/exports/jobs/{id}/download` (403/404 keys); stalled jobs FAILED (`transfer.failed_stalled`, a job `errorKey`, not a registry error code); weekly/monthly day required. (F-249, F-567, F-564)
- **imports**: 409 `transfer.import.preview.not_previewable`; failed-rows file; imports write no status. (#7: F-075–F-079)

### screens.json

Removed gap `D7` from `tax` and `newsletter` (issue #20: merged in #167; routes present). `D6` kept on `claims` (see top). No match
prefix changed: every new operation was already on a screen.

### Checked, no screen change needed

- Sections with no `/admin` operation or no panel consequence: TRUST_PROXY/ADMIN_APP_URL config, public reads, checkout/cart,
  pay-link, `/payments/return|redirect`, sitemap/SEO, waitlist, public forms, saved items, membership renewals (customer side),
  album downloads, the `isRequired` description (#18), the `POST /admin/media/editor` description (#155), "named schemas" (#20 A5,
  documentation only), the 429 added on every route (foundation covers it), `GET /admin/users?ids=` (spec only).
- **organizations** now has text (rank on members, 403 `organization.platform_admin_required` for key/status, member fields
  written together; #5 F-025–F-033, F-299).
- Sections read, no screen change (for the sections before line 946 of the diff I read the rows that name an `/admin` operation, not
  every prose paragraph; sections with no such row were judged from their title and rows): "Before 1.0.0", "An error key is contract, from 1.0.0", "The install tier may grant a
  capability…" (F-232, rank on grants only), "A bulk result no longer carries a fault's text…" (bulk already says read
  `errorKey`; sale-rules audit diff only), "Baskets, codes, campaigns and delivery slots…" (rulebook preview `lines[].quantity`,
  VAT number not rechecked: minor), "Checkout, downloads, tax and promotions, second part" (GIFT rule refusal covered by `legacy`;
  campaign ceiling and `vatIdConfirmationNote` minor), "Reach checks…" (module capabilities in the role enum: nothing to show),
  "An import no longer writes a status…" (on imports), "The content model stops losing data on edit" (the force/key-rename rows:
  no new refusal for the panel), "The document says once what a generated client needs" (foundation's concern),
  "Editorial and assist repairs" (rollback 409 same key as restore, already under entries via the restore), "Every proof of a
  secret counts toward one lock…", "A block on one action…", "Every sensitive action counts its failures…", "Changing an
  account's second factors needs a step-up…" (all `/auth` or `/me`, foundation's step-up), "Ended sessions stay ended…",
  "What the public may read…", "Search matches and quotes only…", "A trail names only the parents…", "People, consent and
  personal data…" (phone change and private posts taken; erasure fix internal), "The customer's order and the subscriber
  file" (newsletter taken), "Money in, money out" (reject reason taken; wallet ledger key internal), "Instance-wide records…"
  (taken), "An entry's other reads withhold…" (fields simply absent: no panel change), "A counted unit…", "A sale names its
  piece…" (taken under reservations), "Behaviour: a bulk rehearsal…" (screens.md already describes the real dry run),
  "Engagement: forms, newsletter…" (taken), "Order numbers carry entropy", "Documentation: `isRequired`", "Behaviour: the
  waitlist, the shop pages and currencies" (currencies taken), "Behaviour: memberships and their renewals" (renewals taken),
  "Behaviour: imports, exports, reports, bulk and audit" (taken), "Behaviour: people… round 2" (taken), all four payment
  gateway sections (on payment-methods; the public return/redirect routes are not the panel's).
- bulk, global-search, audit, service-clients, webhooks, menus, collections (409 `collection.member_exists` not added: minor),
  sign-in: no change.
- Gaps `A2` (shell), `B1` (payment-methods), `D14` (translation) left as they are: A2/B1 are outside #20, D14 is still open there.

### Not done / for the caller

- **foundation.md is stale on two points** (not edited, outside this task): "Writing" says that apart from a broadcast's send and a
  stock movement "No other admin operation takes the header today" — now draft writes, placed-order lines, refund, status move,
  claim decide/transition, reservation extend/convert, wallet adjust and stock transfers take `Idempotency-Key` (#132, #172).
  "Step-up" lists only `{ code }` and `{ password }`; a passkey step-up (`webauthn`, `/me/security/step-up/options`) exists (#127).
  `info.version` line still says rc.1.
- **Route description wrong in the code**: `clearStorageMigrationSource` (`src/routes/admin/storage.routes.ts` ~line 406) says
  "Refused unless the migration completed", but the service accepts `FAILED` and `CANCELLED` too, and so does the journey and the
  api-versioning row. The English message `storage.migration_not_completed` has the same narrower wording. Not edited.
- `docs/journeys/13-money/payment-methods.md` J1 still says offline/provider mismatch and lower-case currencies are accepted;
  both are now 422 (F-528, F-529). Not my file.
