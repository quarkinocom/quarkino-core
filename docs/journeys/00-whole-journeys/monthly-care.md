# The instance's monthly care

Nothing is on fire. That is the moment to look, because most of what goes wrong here goes wrong in silence: a
disabled webhook, a file of backups that cannot be read, a tax rate that ended on the first.

## Who, and what must be true first

- **Keeper of the machine** (developer): shell, backups, upgrade. **Operator** with instance reach: queues, audit,
  retention, security. **Owner**: reports and the fiscal check. Two hours, the same day each month.

## The walk in one picture

```mermaid
sequenceDiagram
  participant K as Keeper
  participant S as Server
  participant A as API
  participant O as Operator
  participant W as Owner
  K->>S: "is the newest backup young, is the copy outside"
  K->>S: "restore drill, every few months"
  K->>S: "pull, backup, preflight, upgrade, up"
  S->>O: system.upgrade_completed
  O->>A: "GET /health/ready, /admin/system/info, /admin/system/queues"
  O->>A: "failed jobs, webhooks, channels, refund attempts"
  O->>A: "GET /admin/audit-logs/, /admin/support-visits/, /admin/security/ip-blocks/overview"
  O->>A: "GET /admin/retention/, /admin/retention/dry-run, /admin/privacy/requests"
  W->>A: "GET /admin/reports/{key}, schedules"
  K->>S: "npm run fiscal:audit"
  W->>A: "rates, taxes, terms, prices"
```

## The walk

### 1. The machine (keeper)

1. The backup service writes every 24 hours and keeps 14; it is **unhealthy** when the newest is older than two
   rounds ([backups](../../runbooks/backups.md)). Look at the copy **outside** the host, and that the environment
   file is with it.
2. Every few months restore one into an empty database and start against it. After a **real** restore, erase again
   whoever was erased since ([erasure](data-copy-and-erasure.md)).
3. [Upgrade](../../upgrade.md): set the image, pull, back up, preflight if wished, `upgrade`, `up -d`. Exit 0, 1 or 2
   says whether something was written. `system.upgrade_completed` or `_failed` goes to operations. There is no downgrade: the release just left runs on the newer database (`up -d --no-deps api worker`) as long as the new migrations only added; otherwise restore.
4. Secrets that are due ([rotate](../../runbooks/rotate-secrets.md)); disk for media and backups.

### 2. The queues (operator)

5. `GET /admin/system/queues` → waiting, failed, per queue; `GET /admin/system/queues/{queue}/failed`, read the
   reason, retry what is safe ([running the instance](../04-instance/running-the-instance.md) J2). A failed job
   lives seven days: **a monthly look has missed three weeks**. Weekly is right.
6. `GET /admin/system/info` and `/extension-points` for what is deprecated (J3).
7. Events that gave up: [dead event deliveries](../../runbooks/dead-event-deliveries.md), `system.event_delivery_failed`.

### 3. What goes out

8. Webhooks: a subscription that failed for three days is off
   ([webhooks](../14-messaging/webhooks.md)); nothing resends what it missed.
9. Channels: health, usage, spend ([channels](../14-messaging/channels.md) J4). Failures by kind in the
   [delivery log](../14-messaging/delivery-log-and-tracking.md) J2: 90 days are all there is.
10. Export and report schedules: the disabled and the failing
    ([exports](../15-data-support/export-schedules.md), [reports](../15-data-support/report-schedules.md)), and the
    export quota.

### 4. Money

11. `GET /admin/refund-attempts/?stalePendingMinutes=60` ([refunds](../11-order-desk/refunds.md) J2): without the
    number the stuck ones are hidden.
12. The review queue by each flag ([payment review](../13-money/payment-review.md) J3): seven searches.
13. Wallet drift ([wallet desk](../13-money/wallet-desk.md) J5); low stock and drift of stock, a
    [stocktake](../09-catalogue/stocktakes.md).
14. `npm run fiscal:audit` on the server: gaps in numbering, documents that do not add up.
15. Rates and taxes that end: `commerce.exchange_rate.stale`, `commerce.tax_rate.expiring`,
    `commerce.shipping_rate.unquotable` are mailed every six hours' look; read them, then
    [rates](../09-catalogue/currencies-and-rates.md), [tax rates](../10-promotions-tax-shipping/tax-rates.md).

### 5. People and rights

16. Operators against the staff list; roles against work
    ([roles](../03-governance/roles.md)); invitations still pending; leavers ([the walk](operator-leaves.md)).
17. Audit: role changes, settings, exports, impersonations; the export `system.audit_logs` for whoever asks
    ([audit](../03-governance/audit-log.md) J2). Support visits of the month.
18. Security: blocks, failed sign-ins, sensitive actions ([abuse control](../01-access/abuse-control.md)).
19. Privacy: `GET /admin/privacy/requests`, `GET /admin/retention/` and its dry run
    ([privacy and retention](../02-people/privacy-and-retention.md) J3): how much would go, and whether last night's
    purge ran.

### 6. The site

20. [Broken addresses](../07-site/broken-addresses.md) → redirects; a [link check](../07-site/link-checks.md);
    orphaned pictures ([media](../07-site/media-library.md)); translations waiting for review; stale sister pages.
21. [Reports](../15-data-support/reading-reports.md) of the month, an annotation for what explains them.
22. Terms, prices, delivery windows, campaigns that should have ended.

## Decision points

- **Upgrade now?** Read the release's notes for breaking changes; not on a Friday; only with a backup of the hour.
- **Retry a failed job?** A mail: yes. Something that may have reached a third party: read its record first.
- **Retention shorter?** The dry run counts first. What is gone is gone from support's answers too.

## Where it breaks off, and how it is picked up

| Where                           | What is left                                                                 | How to go on                                            |
| ------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------- |
| Preflight fails                 | Exit 2, the old release runs                                                 | Mend, again                                             |
| A migration fails in the middle | The statements before the failure are in ([migrations](../../migrations.md)) | Restore the backup of the hour; or the guide's rollback |
| Upgraded, worker not restarted  | Old jobs on a new schema                                                     | `up -d` for both                                        |
| A backup cannot be read         | The one before                                                               | That is why there is a drill                            |
| The keeper is ill               | Nothing happens                                                              | The list must be in two heads                           |

## What others see at the same moment

- **Visitors and operators** during an upgrade: a stop of both processes; sessions are rows in the database and go on (_unverified_ by a run). Open realtime streams reconnect ([realtime](../04-instance/realtime.md)).
- **Outside systems**: what was in the outbox goes out after it (_unverified_ by a run).

## Hand-overs

Keeper → operator (upgraded: look at the queues); operator → desk (stuck money); operator → owner (what the numbers
say); owner → keeper (years, retention, secrets).

## Seen as a product

1. **There is no page "since last month".** Everything above is a list to be opened one by one, and the two worst
   (a disabled webhook, a stuck refund) are quiet.
2. Seven days for failed jobs and three for webhook retries assume a weekly eye. The mail that would replace it
   exists for schedules, channels and events, and not for failed jobs.
3. Backups and erasure do not know of each other.
