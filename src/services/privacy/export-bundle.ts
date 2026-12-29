import { prisma } from "../../database/prisma.js";
import { listSessions } from "../security/session.service.js";
import { listSecurityActivity } from "../security/activity-feed.service.js";
import { resolvePreferences } from "../account/preferences.service.js";
import { NotFoundError } from "../../utils/app-error.js";
import { buildRecordSections } from "./export-records.js";
import { HistoryTargetType } from "../history/constants.js";
import { GOOGLE_PROVIDER_KEY } from "../identity/google.js";
import { exportSectionBuilders } from "./export-section-builders.js";

/**
 * What a person is given when they ask for their data (#547, T547.2a).
 *
 * ## Versioned, sectioned, and never a spread
 *
 * Art. 15 wants a commonly used electronic format; Art. 20 wants a structured,
 * machine-readable one. A JSON document with named sections and a schema
 * version satisfies both, and a dump of table rows satisfies neither — the
 * regulation's own guidance is explicit that a plain text dump without field
 * labels is not "structured".
 *
 * Every field below is picked by hand. That is deliberate and it is the whole
 * security design: `...row` would put a password hash, a token or somebody
 * else's id into a file the person then emails to themselves. The recursive
 * assertion in `export-bundle.test.ts` is the second line of that defence, not
 * the first.
 *
 * ## The map decides what is here; this decides where
 *
 * `personal-data.ts` classifies every model. `export-sections.ts` says which
 * section answers for it, or names the task that will. A model classified
 * `full` or `summary` and absent from both fails a test — hand-written is how a
 * model gets forgotten, and this is what stops that.
 *
 * ## Nothing about anybody else
 *
 * A security event caused by an operator names the ACT, not the operator's
 * address — the rule T34.3a settled for the activity feed, inherited here by
 * calling that feed rather than re-querying the audit log.
 */

/**
 * The document's shape version.
 *
 * Pinned by a test, so changing what a person receives is a deliberate act
 * rather than a side effect. A consumer that parsed version 1 must be able to
 * tell that it is looking at something else.
 */
export const EXPORT_SCHEMA_VERSION = 1;

/** How much of a paginated source one bundle will read. */
const PAGE = 200;
const MAX_PAGES = 50;

export interface DataExportBundle {
  schemaVersion: number;
  generatedAt: string;
  subject: { id: string; email: string | null };
  sections: Record<string, unknown>;
}

/**
 * Read every page of a paginated source.
 *
 * The bundle wants everything and the services page — so it pages, rather than
 * growing a second query beside the one definition of what a session is. The
 * cap is a guard against an unbounded read, and hitting it is recorded in the
 * section rather than silently truncating: an export that quietly stopped early
 * would be an answer that looks complete and is not.
 */
async function collectAll<T>(
  read: (page: number) => Promise<{ items: T[]; total: number }>,
): Promise<{ items: T[]; truncated: boolean }> {
  const items: T[] = [];
  let total = Infinity;
  for (let page = 1; page <= MAX_PAGES && items.length < total; page += 1) {
    const chunk = await read(page);
    total = chunk.total;
    items.push(...chunk.items);
    if (chunk.items.length === 0) break;
  }
  return { items, truncated: items.length < total };
}

const iso = (value: Date | null | undefined): string | null => value?.toISOString() ?? null;

/** The address Google last reported for a link, as the old `google_identities.email` held it. */
const googleEmail = (identity: { profile: unknown }): string | null => {
  const profile = identity.profile;
  if (profile === null || typeof profile !== "object" || Array.isArray(profile)) return null;
  const email = (profile as Record<string, unknown>).email;
  return typeof email === "string" ? email : null;
};

export async function buildExportBundle(userId: string): Promise<DataExportBundle> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || user.deletedAt) throw new NotFoundError({ messageKey: "user.not_found" });

  const sections: Record<string, unknown> = {};
  // What is reached by ADDRESS as well as by account is reached that way only
  // where the account has the address (M80 T80.16): `{ email: null }` would not
  // be "none", it would be every row whose address is empty.
  const byEmail = user.email ? [{ email: user.email }] : [];
  // A delivery names whatever it was written to, which for an account without
  // an email is its phone.
  const byRecipient = [user.email, user.phone].flatMap((address) =>
    address ? [{ recipient: address }] : [],
  );

  // --- who they are -------------------------------------------------------

  sections.profile = {
    id: user.id,
    email: user.email,
    // A change they started and have not confirmed is theirs to see.
    pendingEmail: user.pendingEmail,
    emailVerified: iso(user.emailVerifiedAt),
    firstName: user.firstName,
    lastName: user.lastName,
    phone: user.phone,
    // A change they started and have not confirmed is theirs to see \u2014 the
    // same rule `pendingEmail` above follows (#1086).
    pendingPhone: user.pendingPhone,
    phoneVerified: iso(user.phoneVerifiedAt),
    username: user.username,
    preferredLocale: user.locale,
    panelLocale: user.panelLocale,
    status: user.status,
    role: user.role,
    metadata: user.metadata,
    registeredAt: iso(user.createdAt),
    lastSignInAt: iso(user.lastLoginAt),
  };

  sections.preferences = resolvePreferences(user.preferences);

  sections.addresses = (
    await prisma.address.findMany({ where: { userId }, orderBy: { createdAt: "asc" } })
  ).map((row) => ({
    id: row.id,
    label: row.label,
    firstName: row.firstName,
    lastName: row.lastName,
    company: row.company,
    address1: row.address1,
    address2: row.address2,
    city: row.city,
    province: row.province,
    zip: row.zip,
    countryCode: row.countryCode,
    phone: row.phone,
    secondPhone: row.secondPhone,
    latitude: row.latitude,
    longitude: row.longitude,
    // Which stored number this address names (M54 T54.1). The id rather than
    // the number: the number itself is rendered in `contactNumbers`, and
    // repeating it here would put the same personal datum in two sections.
    userPhoneId: row.userPhoneId,
    isDefault: row.isDefault,
    addedAt: iso(row.createdAt),
  }));

  // M54 T54.1 AC 8. The whole row is the number, so every column of it is
  // rendered — there is nothing on a contact number that is not about the
  // person. `verifiedAt` is always null in M54 and is shown anyway: a person
  // reading their own file should see the field exists rather than discover
  // later that we held one they were never told about.
  sections.contactNumbers = (
    await prisma.userPhone.findMany({ where: { userId }, orderBy: { createdAt: "asc" } })
  ).map((row) => ({
    id: row.id,
    number: row.number,
    label: row.label,
    isPrimary: row.isPrimary,
    verifiedAt: iso(row.verifiedAt),
    addedAt: iso(row.createdAt),
  }));

  const taxProfile = await prisma.customerTaxProfile.findUnique({ where: { userId } });
  sections.taxProfile = taxProfile
    ? {
        isBusiness: taxProfile.isBusiness,
        businessName: taxProfile.businessName,
        vatId: taxProfile.vatId,
        vatIdCountry: taxProfile.vatIdCountry,
        vatIdValid: taxProfile.vatIdValid,
        vatIdValidatedAt: iso(taxProfile.vatIdValidatedAt),
        vatIdRegisteredName: taxProfile.vatIdRegisteredName,
        vatIdConfirmationNote: taxProfile.vatIdConfirmationNote,
        taxExempt: taxProfile.taxExempt,
        exemptionReference: taxProfile.exemptionReference,
        exemptionValidUntil: iso(taxProfile.exemptionValidUntil),
        exemptionNote: taxProfile.exemptionNote,
      }
    : null;

  const publicProfile = await prisma.publicProfile.findUnique({ where: { userId } });
  sections.publicProfile = publicProfile
    ? {
        handle: publicProfile.handle,
        displayName: publicProfile.displayName,
        bio: publicProfile.bio,
        avatarAssetId: publicProfile.avatarAssetId,
        isPublic: publicProfile.isPublic,
        // A moderation decision ABOUT them is data about them. The moderator is
        // not: `moderatedById` names somebody else and stays out.
        moderatedAt: iso(publicProfile.moderatedAt),
        moderationNote: publicProfile.moderationNote,
        createdAt: iso(publicProfile.createdAt),
      }
    : null;

  // --- what they agreed to ------------------------------------------------

  const newsletter = await prisma.newsletterSubscriber.findFirst({
    where: { OR: [{ userId }, ...byEmail] },
  });
  // Reached by ADDRESS as well as by account, like the newsletter above:
  // somebody may have asked about a handbag before they ever registered.
  const waitlist = await prisma.stockWaitlistEntry.findMany({
    where: { OR: [{ userId }, ...byEmail] },
    orderBy: { createdAt: "asc" },
    select: {
      email: true,
      locale: true,
      consentAt: true,
      notifiedAt: true,
      purchasedAt: true,
      unsubscribedAt: true,
      createdAt: true,
      productUnit: { select: { code: true } },
    },
  });

  sections.consents = {
    marketing: {
      granted: user.marketingConsent,
      updatedAt: iso(user.marketingConsentUpdatedAt),
    },
    // Never the unsubscribe token, for the same reason the newsletter's is
    // withheld below: it is a credential for acting on the subscription, not a
    // fact about it.
    backInStockWaitlist: waitlist.map((row) => ({
      product: row.productUnit.code,
      email: row.email,
      locale: row.locale,
      consentAt: iso(row.consentAt),
      notifiedAt: iso(row.notifiedAt),
      purchasedAt: iso(row.purchasedAt),
      unsubscribedAt: iso(row.unsubscribedAt),
      joinedAt: iso(row.createdAt),
    })),
    // Never the confirmation or unsubscribe token: they are credentials for
    // acting on the subscription, not facts about it.
    newsletter: newsletter
      ? {
          email: newsletter.email,
          status: newsletter.consentStatus,
          source: newsletter.source,
          confirmedAt: iso(newsletter.confirmedAt),
          unsubscribedAt: iso(newsletter.unsubscribedAt),
          subscribedAt: iso(newsletter.createdAt),
        }
      : null,
  };

  // --- how they get in ----------------------------------------------------

  const [google, passkeys, devices] = await Promise.all([
    // M81 T81.22: a Google link is an outside identity. The line below says
    // what it said before, read from where the link is now kept.
    prisma.externalIdentity.findFirst({ where: { userId, provider: GOOGLE_PROVIDER_KEY } }),
    prisma.webAuthnCredential.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
    prisma.trustedDevice.findMany({
      where: { userId, revokedAt: null },
      orderBy: { createdAt: "asc" },
    }),
  ]);
  const sessions = await collectAll(async (page) => {
    const result = await listSessions(userId, undefined, { page, pageSize: PAGE });
    return { items: result.sessions, total: result.total };
  });

  // --- who they are to other systems (M81 T81.11) --------------------------
  const identities = await prisma.externalIdentity.findMany({
    where: { userId },
    orderBy: { createdAt: "asc" },
  });
  sections.identities = identities.map((identity) => ({
    provider: identity.provider,
    subject: identity.subject,
    profile: identity.profile,
    linkedAt: iso(identity.createdAt),
    verifiedAt: iso(identity.verifiedAt),
    lastSeenAt: iso(identity.lastSeenAt),
  }));

  sections.signIn = {
    // The FACT of each method, never the material behind it — and the method is
    // a VALUE rather than a key. `{ password: … }` would put a
    // credential-shaped word in the document's shape, and the rule that keeps
    // hashes out of this file is worth more than the nesting it costs: an
    // absolute rule needs no exemption list, and an exemption list is a thing
    // that grows. It also matches the vocabulary `GET /auth/config` already
    // uses (T34.4a).
    methods: [
      { method: "password", enabled: user.passwordHash !== null, at: iso(user.passwordChangedAt) },
      ...(google
        ? [
            {
              method: "google",
              enabled: true,
              at: iso(google.createdAt),
              email: googleEmail(google),
            },
          ]
        : []),
    ],
    twoFactor: {
      enabled: user.twoFactorEnabledAt !== null,
      enabledAt: iso(user.twoFactorEnabledAt),
    },
    passkeys: passkeys.map((key) => ({
      label: key.label,
      transports: key.transports,
      addedAt: iso(key.createdAt),
      lastUsedAt: iso(key.lastUsedAt),
    })),
    trustedDevices: devices.map((device) => ({
      label: device.label,
      ipAddress: device.ipAddress,
      userAgent: device.userAgent,
      rememberedAt: iso(device.createdAt),
      lastUsedAt: iso(device.lastUsedAt),
      expiresAt: iso(device.expiresAt),
    })),
    sessions: sessions.items,
    sessionsTruncated: sessions.truncated,
  };

  // --- what happened to the account ---------------------------------------
  //
  // The T34.3a feed, not a second read of the audit log. It is allow-listed,
  // carries no address at all, and names an operator's ACT rather than the
  // operator — three properties that would have to be rebuilt here, and would
  // then be two implementations that can disagree.

  const activity = await collectAll(async (page) => {
    const result = await listSecurityActivity(userId, { page, pageSize: PAGE });
    return { items: result.items, total: result.total };
  });
  sections.securityActivity = { items: activity.items, truncated: activity.truncated };

  // What a support operator OPENED while inside this account (M64 T64.3).
  //
  // A `summary`: the model and the route, never the record id. The id would be
  // a reference into a table this person cannot read, so it tells them nothing
  // and would hand a bundle a second identifier for somebody else's row — the
  // export answers "what was looked at", not "here is a key to it".
  sections.supportVisitReads = (
    await prisma.supportVisitRead.findMany({
      where: { subjectUserId: userId },
      orderBy: { at: "asc" },
      select: { visitId: true, model: true, route: true, at: true },
    })
  ).map((row) => ({
    visitId: row.visitId,
    recordType: row.model,
    route: row.route,
    at: iso(row.at),
  }));

  // Which documents they accepted, and when (M80 T80.15): the same facts the
  // operator holds as proof, including the address and device recorded with
  // each. The text itself is public (`GET /documents/{key}` for the current
  // one) and is not copied into every person's export.
  sections.documentAcceptances = (
    await prisma.termsAcceptance.findMany({
      where: { userId },
      orderBy: { acceptedAt: "asc" },
      select: {
        acceptedAt: true,
        ipAddress: true,
        deviceId: true,
        document: { select: { key: true, title: true } },
        version: { select: { version: true, effectiveAt: true } },
      },
    })
  ).map((row) => ({
    document: row.document.key,
    title: row.document.title,
    version: row.version.version,
    versionEffectiveAt: row.version.effectiveAt ? iso(row.version.effectiveAt) : null,
    acceptedAt: iso(row.acceptedAt),
    ipAddress: row.ipAddress,
    deviceId: row.deviceId,
  }));

  // --- what changed on their record ---------------------------------------
  //
  // The subject's OWN history: changes made to the account row, not changes the
  // account made to somebody else's. The two are different questions and only
  // the first is this person's data — a support operator who is also a customer
  // must not receive the orders they edited for other people by asking for
  // their own file.
  //
  // Values appear only where the tracked-field registry recorded them, and it
  // records none of the columns an erasure scrubs (`history/registry.ts`). So
  // in practice this answers WHAT changed and WHEN, which is the fact about the
  // person; the values are their own current data, which the profile section
  // above already gives them in full.
  const history = await prisma.changeRecord.findMany({
    where: { targetType: HistoryTargetType.User, targetId: userId },
    orderBy: { occurredAt: "desc" },
    take: PAGE,
    include: { fields: { orderBy: { field: "asc" } } },
  });
  sections.changeHistory = {
    items: history.map((row) => ({
      occurredAt: iso(row.occurredAt),
      operation: row.operation,
      // Not the actor. An operator who edited this person's record is a third
      // party, and Art. 15(4) is why their identity stays out of the copy —
      // the same ruling `Remark` is exported under (D37.2).
      changedBy: row.actorKind === "CUSTOMER" ? "you" : "an operator",
      fields: row.fields.map((field) => ({
        field: field.field,
        ...(field.valuesRecorded ? { from: field.oldValue, to: field.newValue } : {}),
        valuesRecorded: field.valuesRecorded,
      })),
    })),
    truncated: history.length === PAGE,
  };

  // --- where they belong --------------------------------------------------

  const [memberships, roles, invitations, labelGrants, teams, introductions] = await Promise.all([
    prisma.membership.findMany({ where: { userId }, include: { organization: true, role: true } }),
    prisma.roleAssignment.findMany({ where: { userId }, include: { role: true } }),
    prisma.organizationInvitation.findMany({
      where: { OR: [...byEmail, { acceptedByUserId: userId }] },
      include: { organization: true },
    }),
    // M56 T56.7 — the labels they were permitted to use. The label's NAME, not
    // the marks they made with it: those are somebody else's records, and they
    // are exported under the section that owns them.
    prisma.labelOperator.findMany({ where: { userId }, include: { label: true } }),
    // #181 — the teams they are on. The team's name, not its other members:
    // those are other people.
    prisma.departmentMember.findMany({
      where: { userId },
      include: { department: { select: { organizationId: true, key: true, name: true } } },
      orderBy: { createdAt: "asc" },
    }),
    // #222 — who made the account for them, where an organisation did. Which
    // operator is that organisation's record, and another person.
    prisma.personIntroduction.findMany({
      where: { userId },
      include: { organization: true },
      orderBy: { createdAt: "asc" },
    }),
  ]);
  sections.organizations = {
    memberships: memberships.map((row) => ({
      organization: { id: row.organizationId, name: row.organization.name },
      role: row.role?.name ?? null,
      status: row.status,
      expiresAt: iso(row.expiresAt),
      joinedAt: iso(row.createdAt),
    })),
    roles: roles.map((row) => ({
      role: row.role.name,
      grantedAt: iso(row.createdAt),
      expiresAt: iso(row.expiresAt),
    })),
    labels: labelGrants.map((row) => ({
      label: row.label.name,
      grantedAt: iso(row.createdAt),
    })),
    departments: teams.map((row) => ({
      organization: { id: row.department.organizationId },
      department: { key: row.department.key, name: row.department.name },
      isLead: row.isLead,
      joinedAt: iso(row.createdAt),
    })),
    // Who invited them is somebody else's identity and stays out.
    invitations: invitations.map((row) => ({
      organization: { id: row.organizationId, name: row.organization.name },
      email: row.email,
      invitedAt: iso(row.createdAt),
      acceptedAt: iso(row.acceptedAt),
      revokedAt: iso(row.revokedAt),
      expiresAt: iso(row.expiresAt),
    })),
    introductions: introductions.map((row) => ({
      organization: { id: row.organizationId, name: row.organization.name },
      email: row.email,
      phone: row.phone,
      enteredAt: iso(row.createdAt),
    })),
  };

  // Every direct upload this person asked permission for (M60 T60.2). The
  // declared type, the declared size and the outcome — never `storageKey`,
  // for exactly the reason the data-export section below withholds its object
  // key: a key reaches bytes, and a document that tells somebody what they
  // uploaded must not become a way to fetch it. What is here is enough to
  // recognise an attempt that was not yours, which is the question this
  // section exists to answer.
  sections.uploads = (
    await prisma.uploadGrant.findMany({
      where: { requestedById: userId },
      orderBy: { createdAt: "asc" },
    })
  ).map((row) => ({
    declaredMimeType: row.declaredMimeType,
    declaredSizeBytes: row.declaredSizeBytes,
    status: row.status,
    requestedAt: iso(row.createdAt),
    expiresAt: iso(row.expiresAt),
    confirmedAt: iso(row.confirmedAt),
    assetId: row.assetId,
  }));

  // Asking for your data is itself something you did, and it records when and
  // from where. Never the object key or the collection token: those reach the
  // file, and this document is not the place to hand out a second way in.
  sections.dataExports = (
    await prisma.dataExportRequest.findMany({ where: { userId }, orderBy: { createdAt: "asc" } })
  ).map((row) => ({
    status: row.status,
    requestedAt: iso(row.createdAt),
    requestedFrom: row.requestedIp,
    completedAt: iso(row.completedAt),
    expiresAt: iso(row.expiresAt),
    collectedAt: iso(row.collectedAt),
    sizeBytes: row.sizeBytes,
  }));

  // An erasure a legal obligation POSTPONED, and the date it will be carried
  // out (M40). This belongs in the bundle more than most of it does: a person
  // who asked to be forgotten and was partly refused is entitled to see the
  // refusal, what it covers, and when it lapses — which is the same
  // transparency Art. 12 requires of the response itself, available afterwards
  // rather than only in an email they may have lost.
  //
  // The document NUMBER, never a link to the document: the point is what is
  // being kept and until when, not a second way to read it.
  sections.erasureRequests = (
    await prisma.pendingErasure.findMany({ where: { userId }, orderBy: { requestedAt: "asc" } })
  ).map((row) => ({
    requestedAt: iso(row.requestedAt),
    retainedDocument: row.documentNumber,
    retainedUntil: iso(row.executableAt),
    dischargedAt: iso(row.dischargedAt),
  }));

  // What was changed on this person's RECORD, and when (M37 T37.1c AC5).
  //
  // Their record, not their actions. An access request answers "what do you
  // hold about me"; what this person themselves DID is the security-activity
  // section above, and answering it twice in two shapes is how two answers
  // start to disagree.
  //
  // No operator identity, on the rule T34.3a settled for the activity feed: the
  // act is the person's data, the third party who performed it is not.
  //
  // Values appear only where the field's sensitivity allowed them to be
  // recorded at all. A field captured as "changed, and no values" says so,
  // rather than showing two blanks that read as a change from nothing to
  // nothing.
  sections.changeHistory = (
    await prisma.changeRecord.findMany({
      where: { targetType: "user", targetId: userId },
      orderBy: { occurredAt: "asc" },
      include: { fields: { orderBy: { field: "asc" } } },
      take: PAGE * MAX_PAGES,
    })
  ).map((row) => ({
    occurredAt: iso(row.occurredAt),
    operation: row.operation,
    changes: row.fields.map((field) =>
      field.valuesRecorded
        ? {
            field: field.field,
            from: field.oldValue,
            to: field.newValue,
            truncated: field.truncated,
          }
        : { field: field.field, valuesRecorded: false },
    ),
  }));

  // Timeline entries this person is named on (M37 T37.2).
  //
  // Their acts and their attestations, not every node on every record they
  // touch: a node's target may belong to somebody else entirely, and an access
  // request answers for the requester's data rather than for the record's.
  sections.timeline = (
    await prisma.timelineNode.findMany({
      where: { OR: [{ actorId: userId }, { confirmedById: userId }] },
      orderBy: { occurredAt: "asc" },
      take: PAGE * MAX_PAGES,
    })
  ).map((row) => ({
    targetType: row.targetType,
    kind: row.kind,
    type: row.type,
    occurredAt: iso(row.occurredAt),
    // Which of the two roles they played, without naming the other party.
    role: row.actorId === userId ? "acted" : "confirmed",
    confirmedAt: iso(row.confirmedAt),
  }));

  // Remarks operators wrote ABOUT this person (M37 T37.3a AC6, D37.2).
  //
  // Nowak (C-434/16) holds that an assessor's comments about a person are that
  // person's data, and the commentary on it is blunt that blanket exemptions
  // for "internal notes" do not exist. So the body and the date are here.
  //
  // The AUTHOR is not. Article 15(4) says the right to a copy must not
  // adversely affect the rights of others, and Recital 63 is the basis for
  // redacting a third party: the operator's identity is not necessary for the
  // requester to verify that processing was lawful, which is what the right is
  // for. Nowak also draws the line this rests on — the right is to the DATA,
  // not to the document.
  //
  // Addressed by TARGET, not by author: these are notes about this person, and
  // a note this person happened to write about somebody ELSE is that other
  // person's data, not theirs.
  sections.remarksAboutYou = (
    await prisma.remark.findMany({
      where: { targetType: "user", targetId: userId },
      orderBy: { createdAt: "asc" },
      take: PAGE * MAX_PAGES,
    })
  ).map((row) => ({ body: row.body, writtenAt: iso(row.createdAt) }));

  // --- the rest of the account's own furniture ----------------------------

  const [inbox, deliveries, pushDevices, notificationPreferences, trackingEvents, digestWindows] =
    await Promise.all([
      prisma.userNotification.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
      // Linked by account OR by address: a guest's deliveries are linked to the
      // account on verification (M41 T41.4c), and until then the address is the
      // only thing that names them. Exporting only the linked ones would hand
      // somebody a partial answer to "what have you sent me".
      prisma.notificationDelivery.findMany({
        where: { OR: [{ userId }, ...byRecipient] },
        orderBy: { createdAt: "asc" },
        take: PAGE * MAX_PAGES,
      }),
      prisma.pushSubscription.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
      prisma.notificationPreference.findMany({
        where: { userId },
        orderBy: [{ groupKey: "asc" }, { channelKind: "asc" }],
      }),
      // Through the delivery, which is how the row reaches a person at all — it
      // holds no address of its own, deliberately.
      prisma.notificationTrackingEvent.findMany({
        where: { delivery: { OR: [{ userId }, ...byRecipient] } },
        orderBy: { occurredAt: "asc" },
        include: { delivery: { select: { eventKey: true } } },
        take: PAGE * MAX_PAGES,
      }),
      // What is waiting to be sent (M51 T51.5a). A window lives for hours, so
      // this is usually empty — and when it is not, "you are about to receive
      // three of these" is a fact about the person that they can only learn
      // from here.
      prisma.notificationDigestWindow.findMany({
        where: { userId, deliveredAt: null },
        orderBy: { closesAt: "asc" },
        include: { _count: { select: { items: true } } },
      }),
    ]);

  sections.notifications = {
    inbox: inbox.map((row) => ({
      kind: row.kind,
      title: row.title,
      body: row.body,
      data: row.data,
      readAt: iso(row.readAt),
      receivedAt: iso(row.createdAt),
    })),
    // A SUMMARY, deliberately: what was sent, where and whether it arrived. The
    // rendered content is not on the row and is not reconstructed here — the
    // export answers "you were told this, on that date", which is the fact the
    // person is owed.
    messagesSent: deliveries.map((row) => ({
      event: row.eventKey,
      channel: row.channelKind,
      sentTo: row.recipient,
      language: row.locale,
      status: row.status,
      sentAt: iso(row.sentAt),
      createdAt: iso(row.createdAt),
    })),
    // The endpoint and the keys are the CAPABILITY to push to that browser, so
    // the export says a browser is registered and never how to reach it.
    pushDevices: pushDevices.map((row) => ({
      label: row.label,
      registeredAt: iso(row.createdAt),
      lastUsedAt: iso(row.lastSuccessAt),
    })),
    // Only the rows they actually SET. The defaults are not exported as though
    // they were choices: a bundle listing eighteen groups the person never
    // touched would read as eighteen decisions they made, and the one row they
    // did set would be lost among them.
    //
    // `channelPreferences`, not `preferences`: the bundle already has a
    // top-level `preferences` section carrying the M34 switch bag, and two
    // sections with one name is how a reader concludes the export contradicts
    // itself. The name says the axis this one adds — a choice per group PER
    // CHANNEL, which the flat bag cannot express.
    channelPreferences: notificationPreferences.map((row) => ({
      group: row.groupKey,
      channel: row.channelKind,
      enabled: row.enabled,
      cadence: row.cadence,
      setAt: iso(row.createdAt),
      changedAt: iso(row.updatedAt),
    })),
    // What the tracking recorded (M51 T51.4c, D51.3.1). Which message, whether
    // it was an open or a click, and when — the whole of it, because there is
    // no part of a behavioural record a person is not entitled to see.
    reading: trackingEvents.map((row) => ({
      event: row.delivery.eventKey,
      what: row.kind,
      at: iso(row.occurredAt),
    })),
    // A SUMMARY, for the reason `messagesSent` is one: each waiting event has
    // its own delivery row and appears there already, so listing the contents
    // again would put the same events in the bundle twice in two shapes.
    pendingDigests: digestWindows.map((row) => ({
      group: row.groupKey,
      channel: row.channelKind,
      waiting: row._count.items,
      closesAt: iso(row.closesAt),
      openedAt: iso(row.createdAt),
    })),
  };

  sections.customerGroups = (
    await prisma.userCustomerGroup.findMany({ where: { userId }, include: { group: true } })
  ).map((row) => ({ group: row.group.name, addedAt: iso(row.createdAt) }));

  // The cards they have authorised us to charge (M48 T48.4a).
  //
  // The gateway's own display hint and the dates, and nothing else. The
  // provider TOKEN is deliberately absent: it is the whole authorisation to
  // take somebody's money, and a bundle a person may email to themselves is not
  // where it belongs — the same ruling `WebAuthnCredential`'s key material gets.
  sections.storedCards = (
    await prisma.paymentMandate.findMany({ where: { userId }, orderBy: { createdAt: "asc" } })
  ).map((row) => ({
    provider: row.providerKey,
    card:
      row.displayBrand && row.displayLast4 ? `${row.displayBrand} ****${row.displayLast4}` : null,
    status: row.status,
    authorisedAt: iso(row.createdAt),
    lastChargedAt: iso(row.lastUsedAt),
    revokedAt: iso(row.revokedAt),
    stoppedWorkingBecause: row.unusableReason,
  }));

  // The memberships they hold (M48 T48.1b). What was bought or granted, for
  // which period, and what it unlocked — a person asking what is held about
  // them must be told about a subscription running against their account, and
  // it is the kind of record that gets missed precisely because the model reads
  // as commerce rather than as identity.
  //
  // `grantReason` IS included. It is an operator's note about this person, and
  // the whole point of the right of access is that a subject sees what was
  // written about them — the change history excludes it because that surface
  // has a wider readership, which is the opposite situation.
  sections.memberships = (
    await prisma.subscription.findMany({
      where: { userId },
      include: {
        plan: { select: { name: true, entitlements: true } },
        usage: { orderBy: { occurredAt: "asc" } },
        chargeAttempts: { orderBy: { attemptedAt: "asc" } },
        cycles: {
          orderBy: { cycleNumber: "asc" },
          include: { document: { select: { documentNumber: true } } },
        },
      },
      orderBy: { createdAt: "asc" },
    })
  ).map((row) => ({
    plan: row.plan.name,
    status: row.status,
    source: row.source,
    startsAt: iso(row.startsAt),
    endsAt: iso(row.endsAt),
    graceEndsAt: iso(row.graceEndsAt),
    paidAt: iso(row.paidAt),
    cancelledAt: iso(row.cancelledAt),
    grantReason: row.grantReason,
    unlocks: row.plan.entitlements,
    // The order id, so they can find the purchase beside it in `orders`.
    orderId: row.orderId,
    // What they actually used of it (M48 T48.3a). Rendered beside the
    // membership rather than in a section of its own: a consumption is
    // meaningless without the allowance it came out of.
    // Without the `reason`: whoever recorded the use wrote it, and no page of the
    // person's shows it, so the copy gives only what and when (#312).
    usage: row.usage.map((entry) => ({
      amount: entry.amount,
      kind: entry.kind,
      at: iso(entry.occurredAt),
    })),
    remaining: row.quotaRemaining,
    // Every attempt to charge them for it (M48 T48.4b). A failed charge that
    // leaves no trace cannot be disputed, and a person is entitled to see the
    // ones that failed as much as the ones that worked.
    charges: row.chargeAttempts.map((attempt) => ({
      attemptedAt: iso(attempt.attemptedAt),
      outcome: attempt.outcome,
      amountMinor: attempt.amountMinor,
      currency: attempt.currencyCode,
      // The gateway's own reason, not a paraphrase — it is what support and
      // the customer's own bank can both act on.
      declineReason: attempt.declineReason,
    })),
    // What each period was priced at, and the invoice issued for it (F-159).
    cycles: row.cycles.map((cycle) => ({
      cycleNumber: cycle.cycleNumber,
      status: cycle.status,
      periodStart: iso(cycle.periodStart),
      periodEnd: iso(cycle.periodEnd),
      netMinor: cycle.netMinor,
      taxMinor: cycle.taxMinor,
      grossMinor: cycle.grossMinor,
      currency: cycle.currencyCode,
      paidAt: iso(cycle.paidAt),
      invoiceNumber: cycle.document?.documentNumber ?? null,
      description: (cycle.invoiceBasis as { lineTitle?: string } | null)?.lineTitle ?? null,
    })),
  }));

  // The trials they have taken (M63 T63.4). A section of its own, because the
  // trial survives the subscription it was taken on — that is the point of the
  // row — and a person asking why they cannot have a free month again is
  // asking about precisely the trial whose membership is gone.
  sections.membershipTrials = (
    await prisma.membershipTrial.findMany({
      where: { userId },
      include: { plan: { select: { name: true } } },
      orderBy: { takenAt: "asc" },
    })
  ).map((row) => ({
    plan: row.plan.name,
    takenAt: iso(row.takenAt),
    // Whether the membership it was taken on still exists. Null is not "no
    // trial" — it is a trial whose subscription has since been removed, which
    // is the state that makes this section worth having.
    subscriptionId: row.subscriptionId,
  }));

  const [savedViews, navPref, widgets, columnPresets] = await Promise.all([
    prisma.savedView.findMany({ where: { ownerId: userId } }),
    prisma.adminNavPref.findUnique({ where: { adminId: userId } }),
    prisma.dashboardWidget.findMany({ where: { adminId: userId } }),
    prisma.exportColumnPreset.findMany({ where: { ownerId: userId } }),
  ]);
  sections.adminWorkspace = {
    savedViews: savedViews.map((row) => ({
      resource: row.resource,
      name: row.name,
      query: row.query,
      isDefault: row.isDefault,
      createdAt: iso(row.createdAt),
    })),
    navigation: navPref
      ? { pinned: navPref.pinned, hidden: navPref.hidden, order: navPref.order }
      : null,
    widgets: widgets.map((row) => ({
      widgetKey: row.widgetKey,
      sortOrder: row.sortOrder,
      size: row.size,
      title: row.title,
      config: row.config,
    })),
    // M57 T57.7 — their saved column sets, beside their saved views for the
    // same reason: both are the operator's own way of working. The keys are
    // an exporter's and its columns', never a value from an exported row.
    exportColumnPresets: columnPresets.map((row) => ({
      exporterKey: row.exporterKey,
      name: row.name,
      columnKeys: row.columnKeys,
      createdAt: iso(row.createdAt),
    })),
  };

  // The other half: what they did rather than who they are (T547.2b).
  Object.assign(
    sections,
    await buildRecordSections({
      id: user.id,
      email: user.email,
      emailVerifiedAt: user.emailVerifiedAt,
      phone: user.phone,
      phoneVerifiedAt: user.phoneVerifiedAt,
      locale: user.locale,
    }),
  );

  // The sections a module renders from its own tables (#182): every known
  // module's, enabled or not, since a module that is off still holds the
  // person's rows. Last, so a section the kernel already wrote is refused
  // rather than overwritten, and two answers to one question are never shipped.
  for (const builder of exportSectionBuilders()) {
    if (Object.hasOwn(sections, builder.section)) {
      throw new Error(`Export section "${builder.section}" is rendered twice.`);
    }
    sections[builder.section] = await builder.build({
      id: user.id,
      email: user.email,
      emailVerified: user.emailVerifiedAt !== null,
    });
  }

  return {
    schemaVersion: EXPORT_SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    subject: { id: user.id, email: user.email },
    sections,
  };
}
