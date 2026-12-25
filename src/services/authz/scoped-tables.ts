import { global_, scoped } from "../../data/models/classify.js";
import { governed, moduleOwnerOf } from "../../data/models/govern.js";
import type { OwnedModel } from "../../data/models/define.js";
import { fromKnownModels } from "../../data/models/known.js";
import { SCHEMA_DIR, readSchemaSources } from "../../data/models/schema-source.js";

/**
 * Which tables an organisation owns (M33 T33.5a).
 *
 * A table that is deliberately global is a DECISION, not an omission — so every
 * model is listed, and every global one carries the reason it is global. The
 * accompanying test fails when a model is added to the schema and not to this
 * file, which is what keeps the list honest as the schema grows rather than
 * true on the day it was written.
 *
 * ## Two groups, and a third distinction inside one of them
 *
 * A model is either `organization`-scoped or `instance`-scoped. Within the
 * scoped group, a row either carries its own `organization_id` or inherits one
 * through a parent it already points at.
 *
 * The difference matters: giving `cart_lines` its own column would be a second
 * source of truth that can disagree with its cart, and a query that filtered on
 * the wrong one would be wrong in a way no test would notice. A line belongs to
 * the organisation its cart does, by construction.
 *
 * ## The reference-data rule
 *
 * Countries, currencies, exchange rates and tax tables are global, and the
 * reason is worth stating plainly: scoping them does not fail loudly. The
 * storefront keeps working and quietly starts disagreeing with itself — one
 * organisation's VAT differing from another's for the same statutory rate. That
 * is the failure the test at `test/unit/scoped-tables.test.ts` pins by name.
 */

/** A model whose rows belong to one organisation. */
export interface OrganizationScoped {
  readonly scope: "organization";
  /**
   * The parent this row inherits its organisation from, or `null` when the row
   * carries its own `organization_id`.
   */
  readonly via: string | null;
}

/** A model whose rows belong to the instance, with the reason recorded. */
export interface InstanceScoped {
  readonly scope: "instance";
  /** Why. Required, because "no column" without a reason is indistinguishable from an oversight. */
  readonly reason: string;
  /**
   * Carries an `organization_id` for FILTERING, while still belonging to the
   * instance (owner decision, 2026-08-24).
   *
   * The distinction is the whole point and is not decoration: a scoping column
   * NARROWS a read by the acting context, and this one must never do that. The
   * audit log is the instance's record of who did what; stamping each row with
   * the organisation the act happened in lets an operator filter one tenant's
   * activity cheaply, but a tenant must still not be able to filter itself out
   * of it. `scopingColumns()` therefore excludes these, and the leakage matrix
   * does not generate a case for them.
   */
  readonly filterColumn?: true;
}

export type TableScope = OrganizationScoped | InstanceScoped;

/** The kernel's own tables. A module's are declared in its tree (`src/modules/<id>/models.ts`, M72 T72.7). */
export const KERNEL_TABLE_SCOPE: Readonly<Record<string, TableScope>> = {
  // ---------------------------------------------------------------------------
  // Organisation-scoped
  // ---------------------------------------------------------------------------
  Asset: scoped(),
  // A LINK between an asset and the record that uses it (M36 T36.2a). It has no
  // organisation column of its own on purpose: the asset already carries one,
  // and a second would be a source of truth that can disagree with it — the
  // `cart_lines` reasoning at the top of this file, applied to media.
  Attachment: scoped("Asset"),
  // The capability to upload ONE object (M60 T60.2). Its own column rather than
  // `scoped("UploadPolicy")`, and the reason is that policies are deliberately
  // instance-wide (D36.3): a grant that reached its organisation through one
  // would have no organisation at all. `Asset` is the model it most resembles
  // and it is `scoped()` for the same reason.
  UploadGrant: scoped(),
  // M42 T42.1a — an export or import run belongs to the organisation the
  // operator ran it IN. It carries its own column rather than inheriting one:
  // a transfer names a DEFINITION and a filter set, not a parent row, so there
  // is nothing above it to inherit from.
  TransferJob: scoped(),
  // M42 T42.2d — a refused row belongs to the job that refused it, and reaches
  // its organisation through that job. Its own column would be a second source
  // of truth for a question the parent has already answered.
  TransferRowError: scoped("TransferJob"),
  // M42 T42.2e — the ledger of what one import touched, reaching its
  // organisation through the job, for the same reason its sibling does.
  TransferTouchedRecord: scoped("TransferJob"),
  // M43 T43.3c — a schedule belongs to the organisation it was created in and
  // carries its own column: it names a REPORT KEY rather than a parent row, so
  // there is nothing above it to inherit from. Its recipients and its runs both
  // hang off the schedule and inherit through it.
  ReportSchedule: scoped(),
  ReportScheduleRecipient: scoped("ReportSchedule"),
  ReportScheduleRun: scoped("ReportSchedule"),

  // ---------------------------------------------------------------------------
  // Instance-wide, each with its reason
  // ---------------------------------------------------------------------------
  Address: global_(
    "the personal address book. Organisations carry their own billing address inline on `organizations`.",
  ),
  UserPhone: global_(
    "a contact number belongs to the PERSON, exactly as their address book does (M54 T54.1). Scoping it " +
      "would mean somebody who buys from two shops on one instance storing the same number twice, and " +
      "correcting a typo in one place leaving the wrong number live in the other.",
  ),
  AdminNavPref: global_("a per-person UI preference."),
  DataExportRequest: global_(
    "a person's request for a copy of their own data (#547). The export answers what the " +
      "INSTANCE holds about them, across every organisation they ever bought from, so scoping " +
      "the request would make a legal answer depend on which organisation happened to be acting " +
      "when it was asked for.",
  ),
  // The vendor arrangement, not a tenant's data (M45 T45.2a): an endpoint, a
  // model name and a secret-boxed credential the INSTANCE holds. Per-tenant
  // provider configurations would mean per-tenant credentials, which is a
  // different product decision and not one this milestone was asked to make.
  AutomationProvider: global_(
    "the instance's arrangement with an external model vendor — its endpoint, its model and its " +
      "credential. An organisation does not have its own contract with the supplier.",
  ),
  AutomationProviderHealth: global_(
    "a provider's breaker state (M61 T61.3) — whether the instance's own vendor arrangement is " +
      "answering. Hangs off the instance-global provider row and carries nothing of anybody's.",
  ),
  ModelUsage: {
    scope: "instance",
    reason:
      "the instance's record of what it spent with an external vendor. The alerts are measured " +
      "against the WHOLE spend, and a read a tenant could narrow would let one filter itself out " +
      "of the month it contributed to — the `AuditLog` reasoning, applied to money.",
    // Stamped with the organisation the spend happened in, so an operator can
    // attribute a bill.
    //
    // Used to narrow exactly ONE read (#988): `memorySavings`, the only
    // tenant-facing endpoint on this model. The reason above is about the
    // ALERTS and it still holds for them — they must see the whole spend, or a
    // tenant could filter itself out of the month it contributed to. It was
    // never an argument for showing one tenant another's translation volume and
    // money, which is what the operator read did.
    filterColumn: true,
  },
  AuditLog: {
    scope: "instance",
    reason:
      "the instance's own record of who did what. Scoping it would let a tenant's actions leave " +
      "the instance's audit — the one record whose value is that nobody can edit it.",
    // Stamped with the organisation the act happened in. The root reads every
    // row; anybody else reads the log in the reach of their grant (#1113), so a
    // read of it narrows or says why not (`organization-scope-reads.test.ts`).
    filterColumn: true,
  },
  // M64 T64.3 — what a support visit read, and how much of it. Instance-wide on
  // `AuditLog`'s and `LoginAttempt`'s reasoning: a support visit is the
  // INSTANCE's record of what an operator did, and an operator acts across
  // tenants. Scoping either would let a tenant's support activity leave the
  // instance's own view of it, which is the same failure `AuditLog` names.
  SupportVisitRead: global_(
    "the instance's record that an operator viewed somebody's data. The read it describes may be of a scoped row, and the record of the LOOK belongs to the instance — the `AuditLog` reasoning exactly.",
  ),
  SupportVisitStat: global_(
    "counts about one support visit. It names no row and no tenant; there is nothing here an organisation could own.",
  ),
  ChangeField: global_("one field of a change record — see `ChangeRecord`."),
  ChangeRecord: global_(
    "the instance's field-level history (M37 T37.1a). It is polymorphic over target types that " +
      "are themselves a mix of organisation-scoped and instance-owned, so a column on the history " +
      "row would be a second, guessable source of truth about an organisation the TARGET already " +
      "knows. Authorisation happens on the target instead: a caller who may not read the record " +
      "may not read its history, and the read resolves the target through its own scoped query.",
  ),
  FieldSet: global_("the reusable field SHAPES — the vocabulary's compositions (M58 T58.4)."),
  Country: global_(
    "reference data. Scoping it would let one organisation's country list silently differ from another's — a functional regression nobody sees until checkout.",
  ),
  Division: global_(
    "geography is reference data, on `Country`'s footing (M54 T54.2 AC 7, D54.1). An organisation " +
      "does not own Milan. Scoping it would let two tenants hold different, silently diverging " +
      "trees for the same world — and an address resolved under one would stop resolving under " +
      "the other. The day a tenant needs a place only it can see is the day for a different " +
      "model, not for making Milan tenant-owned.",
  ),
  // Money is the kernel's since M76 T76.2 (IDEA-76.4, #1315): the kernel reads
  // it with commerce off (the metered-spend conversion, `/config`'s currencies).
  Currency: global_("reference data. Money is an instance-wide fact."),
  ExchangeRate: global_("reference data; a rate is a fact about the world, not about a tenant."),
  DashboardWidget: global_("a per-person dashboard layout."),
  FeatureFlag: global_("which features this INSTALL has, decided by the operator, not per tenant."),
  DivisionPackInstall: global_(
    "a division pack installed on the instance's tree, which is reference data on `Division`'s footing: every organisation sees the same places.",
  ),
  ReferenceDataLedger: global_(
    "the install's record of the reference data it applied (M71 T71.2); a per-organisation row keeps its organisation in the row key.",
  ),
  RecipeApplication: global_(
    "the recipes applied to the instance (M71 T71.8); a recipe writes as the system into the root organisation.",
  ),
  RecipeRecord: global_("what an applied recipe wrote (M71 T71.8), under its application."),
  InstanceUpgrade: global_(
    "the instance's upgrade history (M74 T74.8): the software moves as a whole, above every organisation.",
  ),
  InstalledScheduler: global_(
    "the job schedulers the worker installed (M74 T74.8, #1283): one worker serves every organisation.",
  ),
  DomainEventOutbox: global_(
    "the domain events waiting for their handlers (M76 T76.3): the instance's own queue of facts. A payload names an organisation where its event's schema says so, and a handler narrows by it.",
  ),
  InstanceBootstrap: global_(
    "the instance's own bootstrap (M71 T71.6): one row, what the instance was installed with, above every organisation.",
  ),
  GoogleIdentity: global_(
    "a credential belongs to the person who authenticates with it, not to a company they happen to work for.",
  ),
  ExternalIdentity: global_(
    "who a PERSON is to another system (M81 T81.11). It belongs to the person and not to an organisation: one account acts in every organisation, and a messenger knows the person, not a company.",
  ),
  SessionHandoff: global_(
    "a credential belongs to the person (M81 T81.11): the session it is exchanged for is theirs, and the acting organisation is chosen per request.",
  ),
  TermsDocument: global_(
    "the documents the INSTANCE asks its users to accept (M80 T80.15). A person has one account across every organisation, and what they agreed to on signing up is agreed with the instance.",
  ),
  TermsDocumentVersion: global_(
    "a version of an instance document (M80 T80.15), global with the document it belongs to.",
  ),
  TermsAcceptance: global_(
    "a person's acceptance of an instance document (M80 T80.15), keyed by the PERSON. Every read is by its owner's id; no route lists another person's.",
  ),
  IdempotencyRecord: global_(
    "what a request was answered (M80 T80.8), keyed by its OWNER, a person or a service client (M81 T81.13), and the key they chose. The acting organisation is part of the request's fingerprint, so a key repeated in another organisation is refused as a different request; no read of this table lists rows, and none is by anything but its owner and key.",
  ),
  ServiceClient: global_(
    "an instance's configuration (M81 T81.13, Q81.9): a caller that is not a person belongs to the instance and not to an organisation. A client is not a tenant: a `service` route says for itself whose data it reads, and the scope a client holds does not answer that.",
  ),
  ServiceClientKey: global_(
    "a key of an instance's service client (M81 T81.13), global with the client it belongs to. It is found by its own prefix and by nothing else.",
  ),
  WebhookSubscription: global_(
    "an instance's configuration (#1246, W10): a URL subscribed to domain events speaks for the instance, and four of its events name no organisation. A subscription made in one organisation that received every organisation's orders would be a leak.",
  ),
  WebhookDelivery: global_(
    "one event sent to one of the instance's subscriptions (#1246), global with the subscription it belongs to. Read by its subscription and by nothing else.",
  ),
  LoginAttempt: global_(
    "rate limiting protects the ACCOUNT; per-organisation counters would let an attacker reset the budget by switching context.",
  ),
  Membership: scoped(),
  MessageOverride: global_(
    "the instance's replacement for one catalogue message (#20 D14, ADR D-012 C). Instance " +
      "scope only: a CHECK holds `organization_id` null, and every route refuses a caller " +
      "acting inside one organisation.",
  ),
  IpBlock: global_(
    "the instance's own abuse control (M47 T47.3a). An address is blocked from the SITE, not " +
      "from one tenant — scoping it would mean an attacker blocked by one organisation walks " +
      "straight into the next, which is the failure the control exists to prevent.",
  ),
  AbuseCounter: global_(
    "failure counters behind the instance-wide block decision (M47 T47.3b), for the reason " +
      "`IpBlock` is: the aggregate has to see every attempt, whichever tenant it was aimed at.",
  ),
  Broadcast: global_(
    "one message an operator of the instance decided to send to an audience of accounts (M81 T81.17). An account is global, and so is the outbox its deliveries are written to; the capability that reaches it, `broadcasts:manage`, is the instance's.",
  ),
  NotificationChannel: global_("a transport with credentials on it — an instance integration."),
  NotificationChannelPattern: global_(
    "which approved pattern one of those transports sends for a registry event: configuration of the instance integration it hangs off.",
  ),
  NotificationDelivery: global_("the instance outbox: what was actually sent, by whom, when."),
  NotificationAttempt: global_(
    "one try at one delivery from the instance outbox — which gateway, what it cost. It hangs off a delivery, which is global for the same reason.",
  ),
  NotificationDigestWindow: global_(
    "a batching window for one person's notifications. It belongs to the account and to the " +
      "instance's outbox, neither of which an organisation owns.",
  ),
  NotificationDigestItem: global_(
    "one event waiting in a batching window, which is global for the reason the window is.",
  ),
  NotificationTrackingEvent: global_(
    "an open or a click on one of the instance's own messages. It hangs off a delivery, which is " +
      "global for the same reason: the outbox is the instance's, not an organisation's.",
  ),
  NotificationReceipt: global_(
    "a gateway's delivery callback about one of the instance's own sends. It belongs to the " +
      "attempt it names, which is global for the same reason its delivery is: the outbox is the " +
      "instance's, not an organisation's.",
  ),
  NotificationChannelHealth: global_(
    "whether an instance's own gateway is answering. A provider is up or down for everybody; it is not up for one organisation.",
  ),
  NotificationEvent: global_("the event registry, generated from code."),
  NotificationEventChannel: global_("routing for a registry event."),
  NotificationPreference: global_(
    "one person's own choice about what reaches them. It already names the user, and a person " +
      "does not have a different opinion per organisation — the same reasoning `UserNotification` " +
      "gives: what a notification is ABOUT may be scoped, the decision to receive it is not.",
  ),
  NotificationReminder: global_(
    "the instance's reminder definitions — which lifecycle messages send themselves, and when. Seeded from code and switched by an operator, like the event registry beside it.",
  ),
  NotificationReminderOccurrence: global_(
    "a claim that one reminder is due for one subject. The SUBJECT carries the scope — an order, a hold, a cart, each scoped already — and a copy here would be that scope written twice, free to disagree.",
  ),
  NotificationTemplate: global_("copy for a registry event."),
  OnboardingProgress: global_(
    "how far one PERSON has got through the first-run tour (M62b T62.7). The same reasoning " +
      "`NotificationPreference` gives: the tour belongs to the installation and the progress " +
      "belongs to the account, and nobody has a different amount of it per organisation. A " +
      "scoping column here would be one fact written twice, free to disagree.",
  ),
  Organization: global_(
    "the scope itself — an organisation cannot belong to an organisation without making the whole model circular.",
  ),
  OrganizationKeyClaim: global_(
    "the registry of keys ACROSS organisations (#971). Scoping it to one would defeat the thing " +
      "it exists for: it answers 'has any organisation ever held this key', and an answer " +
      "narrowed to the asking tenant is the question that was already being asked and was " +
      "already wrong. It holds a machine key and a foreign key and nothing else.",
  ),
  OrganizationInvitation: scoped(),
  PersonIntroduction: scoped(), // #222 — whom this organisation's operators entered
  OrganizationSetting: scoped(),
  StorefrontKey: scoped(), // #1106 — a storefront belongs to one organisation
  Department: scoped(), // #181 — a team is one organisation's
  DepartmentMember: scoped("Department"), // #181 — through its department
  PasswordHistory: global_(
    "a credential belongs to the PERSON, like every other credential here. It is also hashes " +
      "and nothing else, so there is nothing in it an organisation could own even in principle " +
      "(M34 T34.4c).",
  ),
  OtpToken: global_("a credential belongs to the person."),
  RecoveryCode: global_("a credential belongs to the person."),
  RefreshToken: global_(
    "a session belongs to the person; the acting organisation is chosen per request (T33.4b), not per session.",
  ),
  Role: global_(
    "one vocabulary instance-wide. A membership names a role (T33.4a), so per-tenant roles would fork the vocabulary and make `assertOutranks` incomparable across organisations.",
  ),
  RoleAssignment: global_(
    "the global role a person holds, distinct from the one their membership grants.",
  ),
  RoleCapability: global_("a grant on an instance-wide role."),
  UserRelation: global_(
    "a person's own list — what they favourited, follow or watch (M44 T44.3a). It replaces " +
      "`SavedArticle` and keeps its answer for the same reason: scoping it would mean a piece " +
      "saved in one context vanishing in another, which is a bookmark that does not work.",
  ),
  SavedView: global_(
    "a per-person filter, keyed by owner. The rows it filters are scoped; the preference is not.",
  ),
  ExportColumnPreset: global_(
    "a per-person column set, keyed by owner (M57 T57.7). `SavedView`'s answer for the same " +
      "reason: the ROWS an export takes are scoped, by the gate, at every citation — the " +
      "operator's list of which columns they like is not a tenant's data.",
  ),
  ExportDestination: scoped(),
  ExportSchedule: scoped(),
  ExportScheduleRun: scoped("ExportSchedule"),
  ProfileFieldDefinition: global_(
    "the QUESTIONS an instance asks its people, which is part of the account model rather than " +
      "of any tenant's data — the same reason `ContentType` is global. A person belongs to " +
      "organisations; the shape of their record does not, or two tenants could not be listed " +
      "together. Whether a tenant may ADD a question is T34.5b's per-role model, not a scoping " +
      "column here.",
  ),
  StorageConfig: global_(
    "the instance's one storage state (where new objects go, the migration-window options): " +
      "objects of every organisation live in the same locations (#158)",
  ),
  StorageMigration: global_(
    "a migration of the instance's stored objects between two locations: every organisation's " +
      "objects move together (#158 C)",
  ),
  StorageMigrationItem: global_(
    "one stored object a migration moved, of any organisation; read only through its migration (#158 C)",
  ),
  StorageWrite: global_(
    "an object about to be written at one of the instance's locations, of any organisation: " +
      "the write journal the source clearing and the reconciliation read (#178)",
  ),
  StorageLocation: global_(
    "an S3 location an operator configured for the instance: objects of every organisation " +
      "live in the same locations (#158)",
  ),
  Setting: global_(
    "instance configuration — the operator's settings for this install, not a tenant's preferences.",
  ),
  // M40 T40.2a — scoped through the ORDER it was issued for, exactly as
  // `OrderLine` is. The document does not carry an organisation column of its
  // own: the order already answers whose sale it was, and a second copy of that
  // answer on an immutable row is a copy that can never be corrected if it is
  // ever wrong.
  // M40 — a postponed erasure request. INSTANCE-wide, not organisation-scoped:
  // a person's right to be forgotten is a fact about the person and the
  // instance holding their data, not about which shop they bought from, and
  // scoping it would let one organisation's discharge run walk past another's
  // obligation.
  PendingErasure: global_(
    "a data subject's postponed erasure request. It belongs to the person and the instance, not to a shop — scoping it would leave some obligations unexecuted by construction.",
  ),
  Label: global_(
    "the operator's own operational vocabulary (M37 T37.4a). One instance, one set of labels — " +
      "the same ruling `Taxonomy` got: entries are scoped, the vocabulary they are filed under " +
      "is not.",
  ),
  LabelOperator: global_(
    "who may use a label (M56 T56.7). The vocabulary is instance-wide, so the grants over it are " +
      "too — a per-organisation answer to 'may this person use this label' would need the label " +
      "to be per-organisation first, and `Label` above settles that it is not.",
  ),
  LabelAssignment: global_(
    "one label on one record. Polymorphic over owner types with different scoping, and every " +
      "write resolves the OWNER first — `labels/label-owner.ts` looks the row up per owner type, " +
      "narrowed by the acting organisation for the nine scoped ones and by existence alone for " +
      "the four declared instance-wide here, and answers 404 either way (#1051). That sentence " +
      "used to say the owner's capability check ran first, which is a check on the owner TYPE " +
      "and was true of a mechanism that did not exist.",
  ),
  Remark: global_(
    "an operator's note against a record (M37 T37.3a). Polymorphic over target types that are a " +
      "mix of organisation-scoped and instance-owned, and every read reaches it THROUGH the " +
      "target, whose own scoped read decides whether the caller may be there at all.",
  ),
  TimelineNode: global_(
    "the instance's record of what happened to a record (M37 T37.2a) — the same answer, for the " +
      "same reason, as `ChangeRecord`: it is polymorphic over target types that are a mix of " +
      "organisation-scoped and instance-owned, and authorisation happens on the TARGET, which is " +
      "resolved through its own scoped read before a node is served.",
  ),
  Translation: global_(
    "the message catalog. One instance speaks one set of languages; per-tenant copy is a branding feature, not a scoping one.",
  ),
  TrustedDevice: global_(
    "a device is trusted for a person, across every organisation they act in.",
  ),
  UploadPolicy: global_(
    "the MODEL of an upload, on the `ContentType` precedent above (M36 D36.3): assets are scoped, the rules they are accepted under are the instance's. Per-organisation policies, if they are ever wanted, are the `OrganizationSetting` overlay — additive — never a scoping column here, which would rewrite every row and every read.",
  ),
  User: global_(
    "a person, not a tenant's record. T33.4a kept people and companies in separate tables precisely so neither is the other's identity; scoping users would rebuild the `persons` table it refused.",
  ),
  PushSubscription: global_(
    "a person's browser. It belongs to the account, and an account is not an organisation's — the same answer every other per-user row here gets.",
  ),
  UserNotification: global_(
    "a person's inbox. It already names the user; what it notifies ABOUT may be scoped, the notification is not.",
  ),
  WebAuthnCredential: global_("a credential belongs to the person."),
};

/**
 * Every model's scope: the kernel's, and those `owned` declare. Refuses a model
 * classified twice. Pure, so the composition checks the units it composes with
 * it before anything reads the registry (M76 D76.4).
 */
export function buildTableScope(
  owned: readonly OwnedModel[],
): Readonly<Record<string, TableScope>> {
  return governed("scoped-tables", KERNEL_TABLE_SCOPE, owned, (declaration) => declaration.scope);
}

/**
 * Every model: the kernel's, and each module's the composition knows, enabled
 * or not (M72 T72.7, M76 D76.4). A module that is off still has its tables, so
 * they are still scoped, and still in the leakage matrix.
 */
export const tableScope = fromKnownModels(buildTableScope);

/** The unit that owns a model: `kernel`, a module's id, or undefined for a model nobody classifies. */
export function modelOwner(model: string): string | undefined {
  return moduleOwnerOf(model) ?? (model in KERNEL_TABLE_SCOPE ? "kernel" : undefined);
}

/**
 * The models whose scoping would break the storefront QUIETLY (AC3).
 *
 * Named explicitly rather than derived, so flipping one of them to
 * organisation-scoped fails a test that says which and why, instead of shipping.
 */
export const REFERENCE_DATA: readonly string[] = [
  "Country",
  // M54 T54.2 — the tree an address, a shipping zone and a coupon gate all
  // resolve against. Scoping it is the quiet kind of break this list exists for:
  // a checkout would stop matching a zone rather than fail.
  "Division",
  "Currency",
  "ExchangeRate",
  "TaxClass",
  "TaxRate",
  "TaxZone",
];

/** Every model name declared in the Prisma schema — the list this file must cover. */
export function modelsInSchema(schemaPath: string = SCHEMA_DIR): string[] {
  const source = readSchemaSources(schemaPath);
  return [...source.matchAll(/^model\s+(\w+)\s*\{/gm)].map((m) => m[1]!);
}

/**
 * The models whose `organization_id` NARROWS a read by the acting context.
 *
 * This is the list the leakage matrix is generated from and the list the scope
 * helper applies to. It excludes both the rows that inherit an organisation
 * through a parent and the instance-owned tables that carry a column only for
 * filtering.
 */
export function scopingColumns(): string[] {
  return Object.entries(tableScope())
    .filter(([, v]) => v.scope === "organization" && v.via === null)
    .map(([k]) => k)
    .sort();
}

/**
 * Every model the migration adds an `organization_id` to — the scoping columns
 * plus the instance-owned tables that carry one for filtering.
 *
 * Deliberately a different list from {@link scopingColumns}: a caller that
 * confused the two would narrow the audit log by the acting context, which is
 * precisely what the audit log must not do.
 */
export function modelsNeedingColumn(): string[] {
  return [
    ...scopingColumns(),
    ...Object.entries(tableScope())
      .filter(([, v]) => v.scope === "instance" && v.filterColumn)
      .map(([k]) => k),
  ].sort();
}
