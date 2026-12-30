import { defineNotificationEvent, type NotificationEventDefinition } from "./define.js";

/**
 * Admin/ops-facing events (the deferred M9 T9.3). All target the ADMIN audience,
 * delivered to the ops inbox (`ops_notification_emails`, falling back to the
 * lead list). New-submission→ops is intentionally NOT here — it is already
 * delivered by `form.lead_notification` (T7.1), so adding it would double-send.
 */
export const opsEvents: NotificationEventDefinition[] = [
  defineNotificationEvent({
    key: "security.ip_block.created",
    label: "Abuse control blocked an address",
    description:
      "Abuse control created an automatic block after repeated failures against a sensitive " +
      "action. RATE-LIMITED at the sender: a campaign produces one alert rather than one per " +
      "block, because a thousand alerts about a thousand blocks is not a thousand times as " +
      "useful — it is an inbox nobody reads during the incident it was meant to warn about.",
    audience: { admin: true },
    group: "ops_security",
    channels: ["EMAIL_SMTP"],
    // The HASH, never the address. An operator can correlate it with the block
    // list; nobody gets an address book out of their inbox.
    variables: ["action", "reason", "offence", "minutes", "addressHash", "at"],
    // Set at the M41 merge, from the value M47 recorded here for it (2026-08-31).
    // Not a close call: an operator being told that abuse control fired is
    // being told the consequence of something that happened, which they are
    // owed. It is not a digest and it is not marketing.
    transactional: true,
    defaults: {
      subject: "Abuse control blocked an address — {{siteName}}",
      body: "<p>An address was blocked automatically after repeated failures.</p><p>Action: <strong>{{action}}</strong> · Reason: {{reason}}</p><p>Offence #{{offence}}, blocked for {{minutes}} minutes.</p><p>Address hash: <code>{{addressHash}}</code> · {{at}}</p>",
    },
  }),
  defineNotificationEvent({
    key: "admin.login.succeeded",
    label: "Admin sign-in (success)",
    description: "A back-office admin signed in successfully.",
    audience: { admin: true },
    group: "ops_security",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["email", "ip", "at"],
    defaults: {
      subject: "Admin sign-in — {{siteName}}",
      body: "<p>A successful admin sign-in occurred.</p><p>Account: <strong>{{email}}</strong></p><p>IP: {{ip}} · {{at}}</p>",
    },
  }),
  defineNotificationEvent({
    key: "admin.login.failed",
    label: "Admin sign-in (failed)",
    description: "A failed password attempt against a known admin account.",
    audience: { admin: true },
    group: "ops_security",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["email", "ip", "at"],
    defaults: {
      subject: "Failed admin sign-in attempt — {{siteName}}",
      body: "<p>A failed sign-in attempt for the admin account <strong>{{email}}</strong>.</p><p>IP: {{ip}} · {{at}}</p>",
    },
  }),
  defineNotificationEvent({
    key: "auth.login.locked",
    label: "Account temporarily locked (security)",
    description: "An account was soft-locked after repeated failed sign-ins.",
    audience: { admin: true },
    group: "ops_security",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["email", "ip", "at"],
    defaults: {
      subject: "Account temporarily locked — {{siteName}}",
      body: "<p>The account <strong>{{email}}</strong> was temporarily locked after repeated failed sign-in attempts.</p><p>IP: {{ip}} · {{at}}</p>",
    },
  }),
  defineNotificationEvent({
    key: "order.paid.ops",
    label: "New paid order (ops)",
    description: "Alerts the ops inbox that a new order was paid.",
    audience: { admin: true },
    group: "ops_commerce",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["orderNumber", "formattedTotal"],
    defaults: {
      subject: "New paid order — {{orderNumber}}",
      body: "<p>A new paid order arrived: <strong>{{orderNumber}}</strong> ({{formattedTotal}}).</p>",
    },
  }),
  defineNotificationEvent({
    key: "order.invoice_not_issued.ops",
    label: "A paid order has no invoice (ops)",
    description:
      "Alerts the ops inbox that a paid order has no invoice: its frozen record cannot support one, " +
      "or it was finished without a move that issues it.",
    audience: { admin: true },
    group: "ops_commerce",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["orderNumber", "missing"],
    defaults: {
      subject: "Paid without an invoice — {{orderNumber}}",
      body: "<p>Order <strong>{{orderNumber}}</strong> was paid, and no invoice was issued for it. Missing: {{missing}}.</p>",
    },
  }),
  defineNotificationEvent({
    key: "ops.export_quota.exceeded",
    label: "An operator's exports crossed the volume threshold",
    description:
      "One operator's completed exports totalled more rows in the rolling period than the " +
      "quota allows (M56 T56.5, #379). NOTHING WAS REFUSED — the owner chose a soft ceiling, " +
      "so this alert and its audit entry are the control rather than a notice that a control " +
      "fired. Deduped to one message per operator per period, because the alert an operator " +
      "receives eleven times is the alert they filter.",
    audience: { admin: true },
    group: "ops_security",
    channels: ["EMAIL_SMTP"],
    // The NUMBERS, not just the fact. An alert that says "quota exceeded" and
    // makes the reader open a dashboard to learn anything is an alert that gets
    // muted, and then the one time it matters nobody is reading it. The
    // exporter keys are here for the same reason: eleven thousand rows and
    // eleven thousand rows OF CUSTOMERS are different messages.
    variables: ["operator", "operatorId", "rows", "threshold", "periodDays", "jobs", "exported"],
    transactional: true,
    defaults: {
      subject: "Export volume: {{operator}} took {{rows}} rows in {{periodDays}} days",
      body: "<p><strong>{{operator}}</strong> ({{operatorId}}) has exported <strong>{{rows}}</strong> rows across {{jobs}} export(s) in the last {{periodDays}} days, past the threshold of {{threshold}}.</p><p>Exported: {{exported}}</p><p>Nothing was refused — this is a visibility alert, not a block. Review the audit log if this was not expected.</p>",
    },
  }),
  defineNotificationEvent({
    key: "admin.bulk_action",
    label: "Bulk action summary (ops)",
    description: "A back-office bulk action ran on many records (large batch or partial failure).",
    audience: { admin: true },
    group: "ops_security",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["resource", "action", "processed", "succeeded", "failed", "actor"],
    defaults: {
      subject: "Bulk action: {{action}} on {{resource}} — {{succeeded}}/{{processed}} ok",
      body: "<p>A bulk <strong>{{action}}</strong> on <strong>{{resource}}</strong> completed.</p><p>Processed {{processed}} · succeeded {{succeeded}} · failed {{failed}}. By admin {{actor}}.</p>",
    },
  }),
  defineNotificationEvent({
    key: "admin.feature_toggled",
    label: "Feature toggled (ops)",
    description: "A white-label feature module was enabled or disabled from the panel.",
    audience: { admin: true },
    group: "ops_security",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["feature", "key", "state"],
    defaults: {
      subject: "Feature {{state}}: {{feature}}",
      body: "<p>The <strong>{{feature}}</strong> feature ({{key}}) was <strong>{{state}}</strong>.</p>",
    },
  }),
  defineNotificationEvent({
    key: "admin.developer_role_changed",
    label: "Developer tier changed (security)",
    description:
      "The install-level Developer/Owner role was granted to or revoked from an admin account.",
    audience: { admin: true },
    group: "ops_security",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["email", "from", "to", "actor"],
    defaults: {
      subject: "Developer tier changed: {{email}} → {{to}}",
      body: "<p>The developer/owner tier for <strong>{{email}}</strong> changed from <strong>{{from}}</strong> to <strong>{{to}}</strong>, by {{actor}}.</p>",
    },
  }),
  defineNotificationEvent({
    key: "admin.storage_window_alert",
    label: "Storage fallback or mirror used (ops)",
    description:
      "A file missing at its storage location was read from the fallback location, or the mirror location refused a write (#158 B). Sent at most once an hour per location and kind.",
    audience: { admin: true },
    group: "ops_platform",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["kind", "location", "other", "key"],
    defaults: {
      subject: "Storage {{kind}} used for {{location}} — {{siteName}}",
      body:
        "<p>Storage location <strong>{{location}}</strong>: {{kind}} through <strong>{{other}}</strong>, first for <code>{{key}}</code>.</p>" +
        "<p>A fallback read means a file is missing where its row says it is. A mirror failure means the mirror is behind. The counters on <code>/metrics</code> say how often; this message is sent at most once an hour.</p>",
    },
  }),
  defineNotificationEvent({
    key: "admin.secrets_provisioned",
    label: "Instance secrets provisioned (ops)",
    description: "A fresh instance auto-generated one or more of its own secrets on first run.",
    audience: { admin: true },
    group: "ops_security",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["count", "keys"],
    defaults: {
      subject: "Instance secrets provisioned ({{count}})",
      body: "<p>This instance auto-generated {{count}} secret(s) on first run: {{keys}}.</p>",
    },
  }),
  defineNotificationEvent({
    key: "media.regeneration_completed",
    label: "Media renditions rebuilt",
    description:
      "A policy's renditions were regenerated across the library, with how many assets were processed, skipped and failed.",
    audience: { admin: true },
    group: "ops_platform",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["policyKey", "policyName", "processed", "skipped", "failed"],
    defaults: {
      subject: "Renditions rebuilt for {{policyName}} — {{siteName}}",
      body:
        "<p>Renditions were rebuilt for the <strong>{{policyName}}</strong> upload policy ({{policyKey}}).</p>" +
        "<p>Processed: {{processed}} · Skipped (already current): {{skipped}} · Failed: {{failed}}</p>" +
        "<p>A failed asset is one whose original could not be read; it was left alone rather than emptied.</p>",
    },
  }),
  // --- The engine's own health (M41) ----------------------------------------
  //
  // An external gateway is the first dependency in this system that can be down
  // while everything else is up, and a paid one is the first that can run away
  // with money. These three are what the engine says about itself.

  defineNotificationEvent({
    key: "notification.channel_down",
    label: "A notification channel stopped answering",
    description:
      "A channel's circuit breaker opened after repeated OUTAGE failures. Fires ONCE when it opens, not per message — the point is to be told a provider is down, not to be told by every message that discovers it.",
    audience: { admin: true },
    group: "ops_platform",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["channelName", "failureClass", "reason"],
    defaults: {
      subject: "Notification channel down: {{channelName}}",
      body:
        "<p>The <strong>{{channelName}}</strong> channel stopped answering and has been taken out of rotation for a cooldown.</p>" +
        "<p>Classification: {{failureClass}} · {{reason}}</p>" +
        "<p>Messages routed to it are being tried on the next channel in their route. If it is the only one configured, they are recorded as failed rather than lost, and are visible on the ops dashboard.</p>",
    },
  }),
  defineNotificationEvent({
    key: "automation.provider_down",
    label: "An automation provider stopped answering",
    description:
      "An automation provider's circuit breaker opened after repeated availability failures (M61 T61.3). Fires ONCE when it opens, not per call. Calls fall over to the next provider in the purpose's route; with none left they fail as a single-provider outage always did. The alert carries the failure CLASS and never the vendor's own error text.",
    audience: { admin: true },
    group: "ops_platform",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["providerKey", "errorClass"],
    defaults: {
      subject: "Automation provider down: {{providerKey}}",
      body:
        "<p>The <strong>{{providerKey}}</strong> automation provider stopped answering and has been taken out of rotation for a cooldown.</p>" +
        "<p>Classification: {{errorClass}}</p>" +
        "<p>Calls are failing over to the next provider in the route where one is configured. Every attempt — including the failed ones — is in the usage ledger.</p>",
    },
  }),
  defineNotificationEvent({
    key: "notification.spend_threshold",
    label: "Notification spend threshold reached",
    description:
      "This calendar month's spend on metered channels crossed the configured threshold. One of the TWO alerts that stand in for a spend ceiling, which this system deliberately does not have.",
    audience: { admin: true },
    group: "ops_platform",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    // See the twin on `automation.spend_threshold`: `unconvertible` names spend
    // no exchange rate could express in the instance's currency (M68 T68.3,
    // #686 AC 2), and it is empty when everything converted.
    variables: ["spentMinor", "thresholdMinor", "currency", "unconvertible"],
    defaults: {
      subject: "Notification spend has reached its alert threshold",
      body:
        "<p>Metered notification channels have cost {{spentMinor}} ({{currency}}, minor units) this calendar month, against an alert threshold of {{thresholdMinor}}.</p>" +
        "<p>Spend billed in another currency is converted at the newest rate on or before today. Not converted, because no rate covers it: {{unconvertible}} — an empty list here means everything converted.</p>" +
        "<p>Nothing has been stopped: there is no spend ceiling by design. The controls available are the kill switch and the per-channel rate limits.</p>",
    },
  }),
  defineNotificationEvent({
    key: "notification.rate_anomaly",
    label: "Unusual notification send rate",
    description:
      "An unusual number of sends in a short window. The alert that catches a runaway loop WHILE it is happening — the monthly threshold notices one only after it has finished being expensive, so this is not a variant of it.",
    audience: { admin: true },
    group: "ops_platform",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["sends", "windowMinutes", "threshold"],
    defaults: {
      subject: "Unusual notification send rate",
      body:
        "<p>{{sends}} notification sends in the last {{windowMinutes}} minutes, against a threshold of {{threshold}}.</p>" +
        "<p>This is the alert that fires while something is still running away rather than afterwards. If it was not expected, the kill switch stops every metered channel immediately.</p>",
    },
  }),
  // --- scheduled report delivery (M43 T43.3c) --------------------------------
  //
  // All three are ADMIN and all three are transactional, and that is not a
  // close call: an operator being told that the report they asked for is ready,
  // or that it did not go out, or that their schedule was switched off, is
  // being told the consequence of something they set up. None of it is a digest
  // and none of it is marketing.
  defineNotificationEvent({
    key: "report_schedule.delivered",
    label: "A scheduled report is ready",
    description:
      "A scheduled report ran and its export is waiting to be collected. The message carries a " +
      "LINK, never the figures: the file is an M42 export, bound to the recipient who is being " +
      "told about it, and embedding a second rendering in an email is the thing T43.3d deleted.",
    audience: { admin: true },
    group: "ops_platform",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["scheduleName", "reportLabel", "from", "to", "rowCount", "downloadUrl"],
    defaults: {
      subject: "{{reportLabel}} is ready — {{scheduleName}}",
      body:
        "<p><strong>{{reportLabel}}</strong> for {{from}} to {{to}} is ready: {{rowCount}} rows.</p>" +
        '<p><a href="{{downloadUrl}}">Collect the file</a></p>' +
        "<p>The link works only for you and expires with the file. If it has lapsed, run the report again.</p>",
    },
  }),
  defineNotificationEvent({
    key: "report_schedule.failed",
    label: "A scheduled report did not go out",
    description:
      "A firing delivered to nobody, or to fewer people than it should have. The schedule KEEPS " +
      "its cadence — a failure costs one delivery, not the schedule — so this notice is the " +
      "only thing that makes the gap visible.",
    audience: { admin: true },
    group: "ops_platform",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["scheduleName", "reportLabel", "delivered", "refused", "detail", "at"],
    defaults: {
      subject: "A scheduled report did not go out — {{scheduleName}}",
      body:
        "<p><strong>{{reportLabel}}</strong> reached {{delivered}} recipient(s); {{refused}} did not receive it.</p>" +
        "<p>{{detail}}</p>" +
        "<p>The schedule is still running and will fire again on its cadence. · {{at}}</p>",
    },
  }),
  defineNotificationEvent({
    key: "report_schedule.disabled",
    label: "A schedule was switched off because its creator lost access",
    description:
      "The operator who created a schedule no longer holds the report's permission, so the " +
      "schedule was disabled rather than left delivering on their behalf. A schedule is a " +
      "standing disclosure, and one that simply went quiet would be a gap nobody notices.",
    audience: { admin: true },
    group: "ops_platform",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["scheduleName", "reportLabel", "reason", "at"],
    defaults: {
      subject: "A scheduled report was switched off — {{scheduleName}}",
      body:
        "<p>The schedule <strong>{{scheduleName}}</strong> ({{reportLabel}}) has been switched off: {{reason}}.</p>" +
        "<p>It delivered nothing on this firing. Somebody who holds the report's permission can create it again. · {{at}}</p>",
    },
  }),
  defineNotificationEvent({
    key: "export_schedule.disabled",
    label: "A scheduled export was switched off because its creator lost access",
    description:
      "The operator who set up a recurring export no longer holds what it needs — the " +
      "exporter's permission, or the capability that lets personal columns leave the system. " +
      "The schedule was DISABLED rather than narrowed: a nightly file that silently stops " +
      "carrying addresses is one somebody will act on as though it still did.",
    audience: { admin: true },
    group: "ops_platform",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["scheduleName", "exporterKey", "destination", "reason", "at"],
    defaults: {
      subject: "A scheduled export was switched off — {{scheduleName}}",
      body:
        "<p>The schedule <strong>{{scheduleName}}</strong> ({{exporterKey}} → {{destination}}) has been switched off: {{reason}}.</p>" +
        "<p>Nothing was delivered on this firing, and nothing will be until somebody who holds the right creates it again. · {{at}}</p>",
    },
  }),
  defineNotificationEvent({
    key: "export_schedule.failing",
    label: "A scheduled export has failed several times running",
    description:
      "A destination that cannot be reached is not a permission problem, so the schedule keeps " +
      "its cadence and keeps trying — which means a bucket that has quietly gone away would " +
      "otherwise produce no archive and no signal at all. This is the signal.",
    audience: { admin: true },
    group: "ops_platform",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["scheduleName", "destination", "failures", "reason", "at"],
    defaults: {
      subject: "A scheduled export keeps failing — {{scheduleName}}",
      body:
        "<p><strong>{{scheduleName}}</strong> has failed {{failures}} times running against {{destination}}.</p>" +
        "<p>{{reason}}</p>" +
        "<p>The schedule is still enabled and will try again on its cadence — a network failure is not a permission failure. · {{at}}</p>",
    },
  }),
  // --- M60 T60.5 (#204): the only job that deletes objects -------------------
  defineNotificationEvent({
    key: "ops.upload_sweep.large",
    label: "The abandoned-upload sweep removed an unusual number of objects",
    description:
      "One pass of the direct-upload sweep removed more objects than the threshold. It is the " +
      "only job in the system that deletes bytes, and a run that finds hundreds is either a " +
      "genuine incident — a client minting grants it never redeems — or a bug in the sweep " +
      "itself. Both are worth knowing about WHILE it is happening rather than from a log " +
      "somebody opens after already suspecting something. Deduped to one message a day: a sweep " +
      "finding hundreds will find them on the next pass too, and an hourly alert during an " +
      "incident is one that gets muted during the incident.",
    audience: { admin: true },
    group: "ops_platform",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    // `kept` is the interesting number and the reason it is here rather than
    // only in the log: an object left alone because a live asset holds its key
    // means the sweep met the case it exists to be careful about.
    variables: ["swept", "candidates", "failed", "kept", "threshold"],
    defaults: {
      subject: "Abandoned-upload sweep removed {{swept}} objects — {{siteName}}",
      body:
        "<p>One pass of the abandoned-upload sweep removed <strong>{{swept}}</strong> objects, " +
        "against an alert threshold of {{threshold}}.</p>" +
        "<p>Candidates considered: {{candidates}} · Kept because a live asset holds the key: " +
        "{{kept}} · Could not be removed: {{failed}}</p>" +
        "<p>Nothing was refused and nothing is blocked — this is a visibility alert. A run this " +
        "large is either a client minting grants it never redeems, or a defect in the sweep.</p>",
    },
  }),
  // --- B8: the postponed erasures ---------------------------------------------
  defineNotificationEvent({
    key: "ops.erasure_sweep.stuck",
    label: "A postponed erasure is due and could not be carried out",
    description:
      "The scheduled sweep of postponed erasures met requests whose retention has lapsed and " +
      "could not carry them out: a document a credit note still points at, say. The request " +
      "stays pending and is tried again, but the person was told a date and it has passed, so " +
      "an operator has to look. Deduped to one message a day while it lasts.",
    audience: { admin: true },
    group: "ops_platform",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["stuck", "due", "discharged"],
    defaults: {
      subject: "{{stuck}} postponed erasure(s) could not be carried out — {{siteName}}",
      body:
        "<p>The erasure sweep found <strong>{{due}}</strong> request(s) due and carried out " +
        "{{discharged}}. <strong>{{stuck}}</strong> could not be discharged and stay pending.</p>" +
        "<p>The log names each one (<code>deferred erasure could not be discharged</code>). " +
        "<code>npm run privacy:discharge-erasures -- --dry-run</code> lists what is due.</p>",
    },
  }),
  // --- M60 T60.6 (#208): the scan verdict ------------------------------------
  //
  // Two events, and the transitions that deliberately have NONE are worth
  // stating: CLEAN sends nothing (it is the expected outcome and an alert on it
  // is an alert that trains people to ignore alerts), SKIPPED sends nothing (it
  // is what every instance without a scanner records, on every upload), and a
  // SINGLE failure sends nothing — only a sustained run does, because one
  // failure is a network blip and the streak is what means the scanner is down.
  defineNotificationEvent({
    key: "media.scan.infected",
    label: "A scanner found malware in an uploaded file",
    description:
      "A virus scanner found malware in an asset's bytes. The asset is withheld from every " +
      "serving path immediately and its ROW is kept as evidence — an upload that simply " +
      "disappeared is not something an operator can investigate. Deduped per ASSET rather than " +
      "per day: two infected uploads are two things to look at, and collapsing them would hide " +
      "the second.",
    audience: { admin: true },
    group: "ops_security",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    // The signature name and the asset's id, never a link to the bytes and never
    // the file's name: the one thing this message must not become is a way to
    // fetch what was found, and a private file's name would outlive its erasure
    // in every operator's inbox (#331). The id finds it in the media library.
    variables: ["assetId", "mimeType", "sizeBytes", "detail"],
    defaults: {
      subject: "Malware found in an uploaded file — {{siteName}}",
      body:
        "<p>A virus scanner found <strong>{{detail}}</strong> in an uploaded file.</p>" +
        "<p>Asset {{assetId}} ({{mimeType}}, {{sizeBytes}} bytes)</p>" +
        "<p>It is not being served on any path. Its record has been kept deliberately, so there " +
        "is something to investigate; removing the stored bytes is a separate, explicit step.</p>",
    },
  }),
  defineNotificationEvent({
    key: "ops.media_scan.failing",
    label: "The virus scanner has stopped answering",
    description:
      "Several scans in a row ended with no verdict. This matters more than it sounds: a " +
      "FAILED verdict is NOT servable, so a scanner that is down is quietly making every new " +
      "upload unreachable while everything else looks healthy. Fires on the STREAK rather than " +
      "on a single failure, because one failure is a network blip and alerting on it teaches " +
      "people to ignore the alert.",
    audience: { admin: true },
    group: "ops_platform",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    // The vendor's own error text is deliberately absent: it is unbounded input
    // from another process and this message is delivered by email.
    variables: ["streak"],
    defaults: {
      subject: "The virus scanner has stopped answering — {{siteName}}",
      body:
        "<p>The last {{streak}} scans ended without a verdict.</p>" +
        "<p>Files uploaded while this continues are recorded as unscanned and are <strong>not " +
        "served</strong> — failing open would turn the control off exactly when it is " +
        "malfunctioning. They resolve on their own once a scan succeeds.</p>" +
        "<p>Turning scanning off in settings restores serving immediately, and records those " +
        "files honestly as skipped rather than clean.</p>",
    },
  }),
  defineNotificationEvent({
    key: "system.upgrade_completed",
    label: "Upgrade completed",
    description:
      "`quarkino upgrade` finished (M74 T74.8): the migrations applied, the reference data " +
      "synced, and the instance runs the new build.",
    audience: { admin: true },
    group: "ops_platform",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["fromVersion", "toVersion", "duration", "migrations", "at"],
    defaults: {
      subject: "Upgraded to {{toVersion}} — {{siteName}}",
      body:
        "<p>The upgrade from <strong>{{fromVersion}}</strong> to <strong>{{toVersion}}</strong> " +
        "completed in {{duration}}.</p><p>Migrations applied: {{migrations}} · {{at}}</p>",
    },
  }),
  defineNotificationEvent({
    key: "system.upgrade_failed",
    label: "Upgrade failed",
    description:
      "`quarkino upgrade` stopped (M74 T74.8). The command delivers this one itself rather than " +
      "leaving it to the worker, which waits for a successful upgrade before it starts.",
    audience: { admin: true },
    group: "ops_platform",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    // `error` is the database's or the sync's own words, one line, bounded:
    // what a person fixing it needs, and never a URL or a secret.
    variables: ["fromVersion", "toVersion", "phase", "migration", "error", "at"],
    defaults: {
      subject: "The upgrade to {{toVersion}} failed — {{siteName}}",
      body:
        "<p>The upgrade from <strong>{{fromVersion}}</strong> to <strong>{{toVersion}}</strong> " +
        "stopped at <strong>{{phase}}</strong>. Migration: {{migration}}.</p><p>{{error}}</p>" +
        "<p>The API and the worker refuse to start on a database behind their build. Fix the " +
        "cause and run <code>quarkino upgrade</code> again, or restore the backup taken before " +
        "it.</p><p>{{at}}</p>",
    },
  }),
  defineNotificationEvent({
    key: "system.event_delivery_failed",
    label: "A domain event could not be delivered",
    description:
      "A handler failed a domain event on every attempt (M76 T76.3). The delivery is kept in " +
      "the queue's failed set, where it can be read and retried; the event's other handlers " +
      "were not affected.",
    audience: { admin: true },
    group: "ops_platform",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    // 🔒 The event, the handler and the error's first line. Never the payload:
    // an inbox is not where a record's ids are kept.
    variables: ["eventKey", "handlerKey", "deliveryId", "attempts", "error", "at"],
    defaults: {
      subject: "A reaction to {{eventKey}} failed — {{siteName}}",
      body:
        "<p>The handler <strong>{{handlerKey}}</strong> failed the event " +
        "<strong>{{eventKey}}</strong> on each of its {{attempts}} attempts, and will not be " +
        "tried again by itself.</p><p>{{error}}</p><p>Delivery {{deliveryId}} is kept in the " +
        "<code>domain-events</code> queue's failed jobs. Fix the cause, then retry it there. " +
        "The event's other handlers ran as usual.</p><p>{{at}}</p>",
    },
  }),
  defineNotificationEvent({
    key: "webhook_subscription.disabled",
    label: "A webhook subscription was switched off",
    description:
      "The system switched off a URL subscribed to domain events (#1246): its receiver answered " +
      "410 Gone, or nothing but failures for three days. Nothing is sent to it until an " +
      "operator switches it on again; the deliveries already failed can be re-sent.",
    audience: { admin: true },
    group: "ops_platform",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    // 🔒 The host and never the whole URL: a receiver's token is often in its
    // path or query, and an inbox is not where it is kept.
    variables: ["subscriptionId", "host", "description", "reason", "failingSince", "at"],
    defaults: {
      subject: "A webhook subscription was switched off — {{host}}",
      body:
        "<p>The webhook subscription to <strong>{{host}}</strong> ({{description}}) was switched " +
        "off: {{reason}}. It has been failing since {{failingSince}}.</p><p>Nothing is sent to " +
        "it until it is switched on again. Fix the receiver, switch the subscription on, and " +
        "re-send the deliveries it missed. Subscription {{subscriptionId}}.</p><p>{{at}}</p>",
    },
  }),
];

const COMMERCE_KEYS: readonly string[] = ["order.paid.ops", "order.invoice_not_issued.ops"];

/** Commerce's (M72 T72.3): the ops inbox's alerts about orders, which only commerce sends. */
export const paidOrderOpsEvents: readonly NotificationEventDefinition[] = opsEvents.filter(
  (event) => COMMERCE_KEYS.includes(event.key),
);

/** The kernel's: the instance's own operations. */
export const instanceOpsEvents: readonly NotificationEventDefinition[] = opsEvents.filter(
  (event) => !COMMERCE_KEYS.includes(event.key),
);
