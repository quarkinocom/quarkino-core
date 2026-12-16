# T7A.4 — sabotage, and the eighteen witnesses that were wrong

Three breaks against the committed T7A.4 tree (`4dab4a68`), each predicted by
name before running, each restored with `git checkout --` and verified by
`sha256sum -c`.

Baseline: **21 passed** across `export-bundle.test.ts` (16) and the new
`export-bundle-models.test.ts` (5).

---

## Sabotage L — drop a model's rendering, keep its `SECTION_OF` entry

`returns: order.claims.map(…)` → `returns: [].map(…)`. A bundle that no longer
tells anybody about the returns they raised.

**Predicted: 1 failure, naming `Claim` AND `ClaimItem`** — the items are
rendered nested inside the claim, so both go with it — **and every one of
`export-bundle.test.ts`'s sixteen stays green**, `:412`'s section assertion
included, because `orders` is still built by `Order`.

**Got: 1 failed | 20 passed.**

```
a row was written for each of these and the section it is mapped to does not contain it. The
section EXISTS — that is what made this invisible — and the person's row is not in it. Render
the model in `export-bundle.ts` or `export-records.ts` under the section named here, or move
its `SECTION_OF` entry to the section that does render it:
  Claim → sections.orders (the `claimNumber`)
  ClaimItem → sections.orders (the claimed reason the customer typed)
```

That is the whole finding on one screen: **twelve models share `orders`, and
the old rule could not tell two of them going missing from nothing happening.**

---

## Sabotage M — remove a factory

Deleted `SlotBooking`'s entry from `FURNISHES`.

**Predicted: 2 failures** — "nothing furnishes this model", and the coverage
count. The per-model assertion PASSES, because sixty-eight witnesses are all
found and a model nobody furnishes is a model nobody asks about. **Got: 2
failed | 19 passed**, and the second one is Q5's condition working:

```
AssertionError: 68 of 69 models furnished; 0 owed and listed in
`test/integration/export-bundle-furnishing.ts`: expected 68 to be 69
```

A subset nobody can see from the output is a green meaning "not measured". The
count is an assertion rather than a comment so that a **passing** run states it.

---

## Sabotage N — break the PREDICATE (§4i)

Not a missing row this time: a **misfiled** one. `EntryVisit`'s rows were
rendered into `savedArticles`, and `contentRead` was left as an empty array —
so the section still exists and every row is still in the document.

**Predicted: 1 failure, naming `EntryVisit → sections.contentRead`**, and
`export-bundle.test.ts` green throughout, because the section is present.
**Got exactly that.**

Then the second half, which is the point. With the misfiling still in place, the
guard's own predicate was loosened by one word — `bundle.sections[section]`
became `bundle.sections`, a document-wide search:

**Predicted: green. Got: 5 passed.**

The entry id appears in `savedArticles` too, because `UserRelation` is witnessed
by the same value in its own section. A document-wide search finds it there and
calls it evidence about `EntryVisit`. **A row delivered to the wrong section is
a defect, and the loosened predicate reports it as success** — which is the
species this branch is named after, arriving inside the guard written to end it.

Sabotaging the code tests the verdict. Sabotaging the predicate tests the reach.

---

## The three failing sets

|                                              |  L  |  M  |  N  | N + loosened predicate |
| -------------------------------------------- | :-: | :-: | :-: | :--------------------: |
| every mapped model has a factory or is owed  | 🟢  | 🔴  | 🟢  |           🟢           |
| the registry names no unmapped model         | 🟢  | 🟢  | 🟢  |           🟢           |
| every furnishing says how it is recognised   | 🟢  | 🟢  | 🟢  |           🟢           |
| N of M furnished, and the count is visible   | 🟢  | 🔴  | 🟢  |           🟢           |
| a row from all 69 reaches its own section    | 🔴  | 🟢  | 🔴  |         **🟢**         |
| `:412` every mapped SECTION exists           | 🟢  | 🟢  | 🟢  |           🟢           |
| the other fifteen in `export-bundle.test.ts` | 🟢  | 🟢  | 🟢  |           🟢           |

---

## What the first honest run actually found: nothing wrong with the bundle

Fifty-one of sixty-nine models passed immediately. The other eighteen came back
"missing" and **not one was a defect** — every witness had named a value the
bundle withholds on purpose:

| model                                              | the witness I chose   | why the bundle does not emit it                                             |
| -------------------------------------------------- | --------------------- | --------------------------------------------------------------------------- |
| `Cart`                                             | the row id            | the id and the `token` are both withheld — the token reaches a guest basket |
| `CartLine`                                         | the product title     | a line renders as `productEntryId` and a price; it has no title of its own  |
| `DataExportRequest`                                | the row id            | requests render as status and dates                                         |
| `PushSubscription`                                 | the `endpoint`        | the endpoint IS the capability to push to that browser                      |
| `LoginAttempt`                                     | the sign-in `method`  | the feed renders the browser and the outcome                                |
| `AuditLog`                                         | an arbitrary `action` | the customer feed allow-lists **ten** actions and excludes the rest         |
| `OrderRefundAttempt`                               | the row id            | provider key, provider ref and idempotency key are all deliberately out     |
| `SlotBooking`                                      | the slot `label`      | an order renders `slot: { date }`                                           |
| `WalletLedgerEntry`, `WalletDeposit`, `WalletHold` | row ids               | movements render amounts, kinds and reasons                                 |
| `ChangeRecord`                                     | the `batchId`         | the batch, the actor and the target are all withheld                        |
| `NotificationDigestItem`                           | the item `eventKey`   | a pending digest renders a COUNT, deliberately                              |
| `SubscriptionChargeAttempt`                        | the `idempotencyKey`  | a charge renders the gateway's decline reason                               |
| `UserCustomerGroup`                                | the group `key`       | groups render by `name`                                                     |
| `CaseDocument`                                     | the stored file name  | a document is exported BY REFERENCE, as a download path                     |
| `EntryVisit`                                       | the `dedupeKey`       | the key is `u:<their own id>`; the visit renders what was read and when     |
| `UserRelation`                                     | —                     | the query filters `type: "favourite"`; the fixture wrote `SAVED`            |

So the bundle is right today, on all sixty-nine. **Nothing proved that before**,
and the eighteen corrections are now written into the registry beside each
witness, which makes the file a readable statement of what this export
deliberately withholds.

Two models have no exportable value of their own at all, and say so:
`ShipmentItem` renders as a bare quantity — its first witness was the ORDER
LINE's title, which the same section renders anyway, so it would have passed
with shipment items dropped entirely. The same-section collision rule caught it
**before** the verdict ran. It ships 136 of the line's 137 now.

---

## Restore

```
git checkout -- src/services/privacy/export-records.ts
git checkout -- test/integration/export-bundle-furnishing.ts
git checkout -- test/integration/export-bundle-models.test.ts
sha256sum -c …/t7a4-baseline.sha256   →  all OK
```

---

## AC 7 — the audit, one row per mapped model

All sixty-nine render. The "renders" column is not a reading of the builder: it
is the state of the per-model assertion on the committed tree.

| model                       | section            | renders | witnessed by                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------- | ------------------ | :-----: | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Address`                   | `addresses`        |   ✅    | the street line, `address1`                                                                                                                                                                                                                                                                                                                                                         |
| `AdminNavPref`              | `adminWorkspace`   |   ✅    | a pinned navigation key                                                                                                                                                                                                                                                                                                                                                             |
| `DashboardWidget`           | `adminWorkspace`   |   ✅    | the widget key                                                                                                                                                                                                                                                                                                                                                                      |
| `ExportColumnPreset`        | `adminWorkspace`   |   ✅    | the preset `name`                                                                                                                                                                                                                                                                                                                                                                   |
| `SavedView`                 | `adminWorkspace`   |   ✅    | the view `name`                                                                                                                                                                                                                                                                                                                                                                     |
| `Cart`                      | `carts`            |   ✅    | the delivery `note` the customer typed — the row's id and its token are both withheld on purpose                                                                                                                                                                                                                                                                                    |
| `CartCoupon`                | `carts`            |   ✅    | the coupon `code`                                                                                                                                                                                                                                                                                                                                                                   |
| `CartLine`                  | `carts`            |   ✅    | the `productEntryId` of the product the line points at — the line carries no text of its own, and the id is what the section renders                                                                                                                                                                                                                                                |
| `Case`                      | `cases`            |   ✅    | the `trackingCode`                                                                                                                                                                                                                                                                                                                                                                  |
| `CaseDocument`              | `cases`            |   ✅    | the `reviewerNote` left on it. The file itself is exported BY REFERENCE — a download path, never the bytes or the stored name                                                                                                                                                                                                                                                       |
| `CaseEvent`                 | `cases`            |   ✅    | the event `type`                                                                                                                                                                                                                                                                                                                                                                    |
| `ChangeField`               | `changeHistory`    |   ✅    | the changed `field` name                                                                                                                                                                                                                                                                                                                                                            |
| `ChangeRecord`              | `changeHistory`    |   ✅    | the rendered fragment `"operation":"DELETE"`. The record itself carries no text the bundle emits — the batch id, the actor and the target are all withheld — and its child fields are `ChangeField`'s witness, not its own. A deletion beside the update below is the one thing about the record that is the record's.                                                              |
| `NewsletterSubscriber`      | `consents`         |   ✅    | the subscribed address — its own, not the account's, so the waitlist row beside it in the same section cannot stand in for it                                                                                                                                                                                                                                                       |
| `StockWaitlistEntry`        | `consents`         |   ✅    | the waited-for unit's `code`                                                                                                                                                                                                                                                                                                                                                        |
| `EntryVisit`                | `contentRead`      |   ✅    | the id of the entry that was read                                                                                                                                                                                                                                                                                                                                                   |
| `UserCustomerGroup`         | `customerGroups`   |   ✅    | the group `name`                                                                                                                                                                                                                                                                                                                                                                    |
| `DataExportRequest`         | `dataExports`      |   ✅    | the address it was requested from, `requestedIp`                                                                                                                                                                                                                                                                                                                                    |
| `FormSubmission`            | `enquiries`        |   ✅    | a value the person typed into the form                                                                                                                                                                                                                                                                                                                                              |
| `FormSubmissionReply`       | `enquiries`        |   ✅    | the reply `body`                                                                                                                                                                                                                                                                                                                                                                    |
| `PendingErasure`            | `erasureRequests`  |   ✅    | the withheld document's number                                                                                                                                                                                                                                                                                                                                                      |
| `DownloadGrant`             | `fileRequests`     |   ✅    | the granted `fieldKey`                                                                                                                                                                                                                                                                                                                                                              |
| `MembershipUsage`           | `memberships`      |   ✅    | the usage `reason`                                                                                                                                                                                                                                                                                                                                                                  |
| `Subscription`              | `memberships`      |   ✅    | the `grantReason`                                                                                                                                                                                                                                                                                                                                                                   |
| `SubscriptionChargeAttempt` | `memberships`      |   ✅    | the `declineReason` the gateway gave                                                                                                                                                                                                                                                                                                                                                |
| `NotificationDelivery`      | `notifications`    |   ✅    | the delivery `eventKey`                                                                                                                                                                                                                                                                                                                                                             |
| `NotificationDigestItem`    | `notifications`    |   ✅    | the rendered fragment `"waiting":3`. A pending digest is exported as a COUNT — its items are summarised deliberately, because each one has its own delivery row already                                                                                                                                                                                                             |
| `NotificationDigestWindow`  | `notifications`    |   ✅    | the window `groupKey`                                                                                                                                                                                                                                                                                                                                                               |
| `NotificationPreference`    | `notifications`    |   ✅    | the preference `groupKey`                                                                                                                                                                                                                                                                                                                                                           |
| `NotificationTrackingEvent` | `notifications`    |   ✅    | the tracking event `kind`                                                                                                                                                                                                                                                                                                                                                           |
| `PushSubscription`          | `notifications`    |   ✅    | the device `label`. NOT the endpoint: that is the capability to push to the browser and the bundle withholds it deliberately                                                                                                                                                                                                                                                        |
| `UserNotification`          | `notifications`    |   ✅    | the notification `title`                                                                                                                                                                                                                                                                                                                                                            |
| `Claim`                     | `orders`           |   ✅    | the `claimNumber`                                                                                                                                                                                                                                                                                                                                                                   |
| `ClaimItem`                 | `orders`           |   ✅    | the claimed reason the customer typed                                                                                                                                                                                                                                                                                                                                               |
| `LegalDocument`             | `orders`           |   ✅    | the `documentNumber`                                                                                                                                                                                                                                                                                                                                                                |
| `LegalDocumentLine`         | `orders`           |   ✅    | the line `title`                                                                                                                                                                                                                                                                                                                                                                    |
| `Order`                     | `orders`           |   ✅    | the `orderNumber`                                                                                                                                                                                                                                                                                                                                                                   |
| `OrderEvent`                | `orders`           |   ✅    | the event `type`                                                                                                                                                                                                                                                                                                                                                                    |
| `OrderLine`                 | `orders`           |   ✅    | the line `title`                                                                                                                                                                                                                                                                                                                                                                    |
| `OrderRefundAttempt`        | `orders`           |   ✅    | the `failureReason` the gateway gave — the attempt's id, provider key and idempotency key are all deliberately withheld                                                                                                                                                                                                                                                             |
| `Shipment`                  | `orders`           |   ✅    | the `carrierKey` snapshot                                                                                                                                                                                                                                                                                                                                                           |
| `ShipmentItem`              | `orders`           |   ✅    | the rendered fragment `"quantity":136` — the row is exported as a bare quantity and nothing else, so a partial shipment (136 of the line's 137) is the only thing about it that no sibling in `orders` can also produce. Its title would have been the ORDER LINE's, which the same section renders anyway — a witness that would have passed with shipment items dropped entirely. |
| `SlotBooking`               | `orders`           |   ✅    | the booked `slotDate`                                                                                                                                                                                                                                                                                                                                                               |
| `TrackingEvent`             | `orders`           |   ✅    | the tracking `status`                                                                                                                                                                                                                                                                                                                                                               |
| `LabelOperator`             | `organizations`    |   ✅    | the label `name`                                                                                                                                                                                                                                                                                                                                                                    |
| `Membership`                | `organizations`    |   ✅    | the name of the organisation joined — a SECOND one, because the account is already a member of the root and that membership carries no value of its own                                                                                                                                                                                                                             |
| `OrganizationInvitation`    | `organizations`    |   ✅    | the invited address, which is NOT the account's own                                                                                                                                                                                                                                                                                                                                 |
| `RoleAssignment`            | `organizations`    |   ✅    | the assigned role's `name`                                                                                                                                                                                                                                                                                                                                                          |
| `PaymentTransaction`        | `payments`         |   ✅    | the transaction's `trackingCode`                                                                                                                                                                                                                                                                                                                                                    |
| `UgcPost`                   | `posts`            |   ✅    | the post's `bodySource`                                                                                                                                                                                                                                                                                                                                                             |
| `User`                      | `profile`          |   ✅    | the `username`, which the profile section renders verbatim                                                                                                                                                                                                                                                                                                                          |
| `PublicProfile`             | `publicProfile`    |   ✅    | `displayName`                                                                                                                                                                                                                                                                                                                                                                       |
| `UgcReaction`               | `reactions`        |   ✅    | the reacted-to post's id                                                                                                                                                                                                                                                                                                                                                            |
| `Remark`                    | `remarksAboutYou`  |   ✅    | the remark `body`                                                                                                                                                                                                                                                                                                                                                                   |
| `UgcReport`                 | `reportsMade`      |   ✅    | the report `reason`                                                                                                                                                                                                                                                                                                                                                                 |
| `UserRelation`              | `savedArticles`    |   ✅    | the related target's id                                                                                                                                                                                                                                                                                                                                                             |
| `AuditLog`                  | `securityActivity` |   ✅    | the `action` itself, and it must be one the customer feed ALLOW-LISTS. The security section is not a second read of the audit log: `CUSTOMER_VISIBLE_ACTIONS` names ten actions and everything else is excluded by design, so a factory writing an arbitrary action would report a policy as a missing row.                                                                         |
| `LoginAttempt`              | `securityActivity` |   ✅    | the `userAgent` the attempt was made from — the feed renders the browser and the outcome, never the method                                                                                                                                                                                                                                                                          |
| `GoogleIdentity`            | `signIn`           |   ✅    | the Google account's email                                                                                                                                                                                                                                                                                                                                                          |
| `RefreshToken`              | `signIn`           |   ✅    | the session's `userAgent`                                                                                                                                                                                                                                                                                                                                                           |
| `TrustedDevice`             | `signIn`           |   ✅    | the device `label`                                                                                                                                                                                                                                                                                                                                                                  |
| `WebAuthnCredential`        | `signIn`           |   ✅    | the passkey's `label`                                                                                                                                                                                                                                                                                                                                                               |
| `PaymentMandate`            | `storedCards`      |   ✅    | the provider key, which the stored-card section renders                                                                                                                                                                                                                                                                                                                             |
| `CustomerTaxProfile`        | `taxProfile`       |   ✅    | `businessName`                                                                                                                                                                                                                                                                                                                                                                      |
| `TimelineNode`              | `timeline`         |   ✅    | the node `type`                                                                                                                                                                                                                                                                                                                                                                     |
| `Wallet`                    | `wallets`          |   ✅    | the wallet `title`                                                                                                                                                                                                                                                                                                                                                                  |
| `WalletDeposit`             | `wallets`          |   ✅    | the deposit's `reason`                                                                                                                                                                                                                                                                                                                                                              |
| `WalletHold`                | `wallets`          |   ✅    | the hold's `reason`                                                                                                                                                                                                                                                                                                                                                                 |
| `WalletLedgerEntry`         | `wallets`          |   ✅    | the movement's `reason`                                                                                                                                                                                                                                                                                                                                                             |
