# A person asks for their data, and then to be forgotten

Two requests that arrive together. The first a person can do alone; the second only an operator can, it cannot
be undone, and it reaches about a hundred tables in four different ways.

## Who, and what must be true first

- **The person**, signed in, with a fresh proof (step-up). **Privacy operator**: may read the desk and delete
  accounts. **The worker**: builds the copy, and later finishes what the law postpones.
- Legal years for documents, set by the owner ([settings](../04-instance/settings.md)).

## The walk in one picture

```mermaid
sequenceDiagram
  participant P as Person
  participant A as API
  participant W as Worker
  participant I as Inbox
  participant O as Privacy operator
  participant D as Database
  P->>A: "POST /me/data-export"
  A->>W: build
  W->>I: "account.data_export_ready, 72 hours"
  P->>A: "GET /me/data-export/{token}/download (once)"
  P-->>O: "and now delete me (outside)"
  O->>A: "what stands in the way: orders, wallet, membership"
  O->>A: "DELETE /admin/users/{id}"
  A->>D: "purge copies, scrub, delete, detach, retain"
  alt a legal document is too young
    A->>I: privacy.erasure_deferred
    A->>D: a pending erasure with its day
    W->>D: "every 6 hours: the day has come"
  end
```

## The walk

### The copy

1. `POST /me/data-export` with a fresh step-up: three a day, one build at a time
   ([privacy](../02-people/privacy-and-retention.md) J1).
2. The worker collects by the privacy map: every model that is linked to the person by a column, an address or
   a parent, unless it says why not [src/services/privacy/personal-data.ts].
3. `account.data_export_ready` by mail, the link needs their session too. It is spent before the first byte:
   a broken download means asking again. The file dies after 72 hours, by an hourly sweep.
4. The operator sees the request at `GET /admin/privacy/requests` (J2). It is a list to read: the operator can
   neither make a copy for somebody nor fetch one.

### The request to be forgotten

5. It comes by mail, telephone or [a case](complaint.md): **there is no button** for closing or deleting oneself.
6. The operator checks who asks. Then what is open, each on its own screen; **no call lists them together**:

| Look at                                 | Why                                                                                                                                                                                                            | Where                                                                            |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Orders on their way                     | The mails about them will not find anybody; the order stays                                                                                                                                                    | [orders](../11-order-desk/working-an-order.md)                                   |
| Wallet balance                          | It stays on a nameless wallet, out of reach                                                                                                                                                                    | [wallet desk](../13-money/wallet-desk.md)                                        |
| Running membership                      | The kept card is deleted; the membership stays to its end                                                                                                                                                      | [memberships](../13-money/memberships-and-renewal.md)                            |
| Open returns and cases                  | They stay, without a person to answer                                                                                                                                                                          | [returns](../12-buying/return-desk.md), [cases](../15-data-support/case-desk.md) |
| Are they an operator                    | First [take the panel away](operator-leaves.md)                                                                                                                                                                | [roles](../02-people/roles-of-a-person.md) J3                                    |
| Helpdesk conversations                  | They stay for the organisation, their name and number cleared and what they wrote blanked; an agent's replies keep their words. Their copy has the public thread, never a note                                 | the helpdesk (#182, no screen yet)                                               |
| Helpdesk live chat                      | A chat visitor linked to them is blanked and unlinked, and goes 30 days after no conversation names it; an agent profile of theirs is deleted. Their copy has both, and each chat's times, never who served it | the helpdesk (#183, no screen yet)                                               |
| A second account                        | Each is its own erasure                                                                                                                                                                                        | [merge](../02-people/merge-two-accounts.md)                                      |
| A guest's orders under the same address | Are in the copy (account or address: src/services/privacy/export-records.ts:53), and **stay, with the address in them**                                                                                        | [guest](visitor-guest-account.md)                                                |

7. `DELETE /admin/users/{id}` → 204 ([close, reopen, erase](../02-people/close-reopen-and-erase-an-account.md) J3).
   First the stored copies are purged, **before** the refusals are asked
   [src/services/user/admin-user.service.ts:605-608]: a refused erasure costs the person their finished copy.
8. Sessions end at the next request; the address is free for a new account.
9. Legal documents too young: they keep the person's data until 1 January after the set years; a pending erasure
   waits for that day, the person is told (`privacy.erasure_deferred`), and a six-hourly sweep finishes. A sweep
   that cannot finish sends `ops.erasure_sweep.stuck`.

### Every table it touches

Read from the models' own declarations (`src/modules/*/models.ts` and the kernel's map).

- **Scrubbed** (the row stays, the person goes): `User`. The address becomes a tombstone, names, telephone and
  consent are emptied; the language stays.
- **Deleted, kernel**: `Address`, `UserPhone`, `UserNotification`, `UserRelation`, `SavedView`,
  `ExportColumnPreset`, `TransferRowError`, `ReportScheduleRecipient`, `DataExportRequest`, `AdminNavPref`,
  `DashboardWidget`, `RefreshToken`, `OtpToken`, `RecoveryCode`, `PasswordHistory`, `WebAuthnCredential`,
  `TrustedDevice`, `GoogleIdentity`, `ExternalIdentity`, `SessionHandoff`, `TermsAcceptance`,
  `IdempotencyRecord`, `Membership`, `RoleAssignment`, `LabelOperator`, `OrganizationInvitation`,
  `NotificationTrackingEvent`, `NotificationDigestWindow`, `NotificationDigestItem`, `NotificationPreference`,
  `OnboardingProgress`, `PushSubscription`.
- **Deleted, commerce**: `Cart`, `CartCoupon`, `CartLine`, `OrderCoupon`, `PaymentLink`, `StockWaitlistEntry`,
  `Reservation`, `UserCustomerGroup`, `CustomerTaxProfile`, `PaymentMandate`.
- **Deleted, content**: `CollectionItem` (a person's place in a curated rail, and what they saved), `DownloadGrant`, `EntryVisit`,
  `SavedSearch`. **Engagement**: `CaseDownloadToken`, `NewsletterSubscriber`, `UgcPost`, `UgcReaction`,
  `UgcReport`, `PublicProfile`. **Chat bots**: `ChatBotUpdate`.
- **Detached** (the row stays, the link and the naming columns are emptied), kernel: `Asset`, `UploadGrant`,
  `IpBlock`, `InstanceBootstrap`, `NotificationDelivery`. Commerce: `CouponRulebookVersion`, `StockMovement`,
  `InventoryCostingPolicy`, `Stocktake`, `NumberVoid`, `Claim`, `ClaimItem`. Engagement: `CaseEvent`,
  `FormSubmission`, `FormSubmissionReply`. Content: `Entry`, `EntryVersion`, `ShortLink`, `LinkCheckRun`,
  `Redirect`, `TranslationJob`, `BulkTranslationRun`.
- **Retained with a reason**, kernel: `TransferJob`, `TransferTouchedRecord`, `ExportDestination`,
  `ExportSchedule`, `ReportSchedule`, `LoginAttempt`, `AuditLog`, `PendingErasure`, `ChangeRecord`,
  `LabelAssignment`, `Remark`, `TimelineNode`, `ChangeField`, `ModelUsage`, `AbuseCounter`, `SupportVisitRead`.
  Commerce: `CouponRedemption`, `Subscription`, `SubscriptionChargeAttempt`, `MembershipUsage`,
  `MembershipTrial`, `Order`, `OrderEvent`, `OrderRefundAttempt`, `OrderReopen`, `OrderLine`,
  `WarrantyRegistration`, `Shipment`, `ShipmentItem`, `TrackingEvent`, `SlotBooking`, `LegalDocument`,
  `LegalDocumentLine`, `LegalDocumentRender`. Engagement: `Case`, `CaseDocument`. Payments:
  `PaymentTransaction`. Wallet: `Wallet`, `WalletDeposit`, `WalletHold`, `WalletLedgerEntry`.

A retained row may have columns emptied all the same; each model's declaration says which, and with what reason.

### What no database statement reaches

10. Copies outside: files an [export](../15-data-support/exporting-a-list.md) wrote, also to an
    [outside destination](../15-data-support/export-destinations.md); the newsletter's CSV; mail in the
    gateways' own logs; payment providers; receivers of [webhooks](../14-messaging/webhooks.md) (no event
    "erased" is declared); and **backups** for as long as they are kept.

## Decision points

- **Close or erase?** Closing (deactivate) is undone by a press. Erasing is not.
- **Merge first?** A merge carries one account's data into another; erasing then takes both.
- **How long do documents stay?** The owner's setting; until then the person is told a date.

## Where it breaks off, and how it is picked up

| Where                                                               | What is left                                     | How to go on                                                                                                                                     |
| ------------------------------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Build failed or the worker is dead                                  | A pending request, and no second one is accepted | Queues; the desk shows its age                                                                                                                   |
| Link used, expired, or not their session                            | Nothing to fetch                                 | Ask again, within three a day                                                                                                                    |
| Erasure refused (409 `user.last_admin`, `user.last_instance_admin`) | The account, **without its copies**              | Take the refusal away, try again; the person asks for a new copy                                                                                 |
| Transaction failed                                                  | 500; nothing erased, copies gone                 | Try again                                                                                                                                        |
| A backup is restored                                                | **The person is back**                           | Erase again by hand from a list kept outside: the [backup runbook](../../runbooks/backups.md) does not say it, and no command does it (searched) |
| The sweep is stuck                                                  | `ops.erasure_sweep.stuck`                        | Developer                                                                                                                                        |

## What others see at the same moment

- **The person**: signed out; no mail that it is done (the postponing is told, the doing is not).
- **The desk**: their orders with a tombstone. **Readers**: their comments gone; their articles stay, unsigned.
- **Auditor**: the deletion by the operator, with an id.

## Hand-overs

Person → worker → person (the copy); person → operator (**outside**); operator → clock (what is postponed);
clock → operations (only when stuck); operator → whoever keeps copies outside (**nothing tells them**).

## Seen as a product

1. **The right has no button**, and the operator no checklist: step 6's table should be one read.
2. **The copy is purged before the refusal is known.** **Found:** `src/services/user/admin-user.service.ts:605`
   (checked; also in [02](../02-people/close-reopen-and-erase-an-account.md)).
3. A restored backup brings back the erased, and nothing on record outside the database says whom.
4. **An order keeps the buyer's email, delivery address and the recipient's name after the erasure.** checked by the declaration, which names it an owner's decision of 2026-08-26. **Found:** `src/modules/commerce/models.ts:422-434`, model `Order`: `erase: "retain"`, with `email`, `shipTo` and `handedOverTo` among its personal columns; the comment above says the retained rows "stop naming the person", which is true of the account and not of these columns. The invoice needs some of it; who needs the rest, and until when, is the owner's question.
5. **The copy matches orders by the account's address without asking whether it was proved.** **Found:** `src/services/privacy/export-records.ts:46-53` (the same for paying, `src/services/checkout/order-access.ts:106`). An account made by an operator may hold an unproved address; whether one can be signed in to without proving it is _unverified_.
6. [01](../01-access/signing-in.md) says deleting an account is told in 15; it is in 02.
7. `docs/retention.md` lists twelve tables and says several purges do not exist; they do
   ([order and time](order-and-time.md)).
