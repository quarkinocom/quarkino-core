import { prisma } from "../../database/prisma.js";
import { listAttachmentsForOwners } from "../../repositories/media/attachment.repository.js";
import { findAssetsByIds } from "../../repositories/media/asset.repository.js";
import { resolveMessage } from "../../i18n/message-catalog.js";
import { CLAIM_EVIDENCE_GROUP, CLAIM_OWNER_TYPE } from "../media/attachments/groups.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import { customerVisibleOrderEntry } from "../timeline/customer-projection.js";

/**
 * The half of the export that is about what a person DID (#547, T547.2b).
 *
 * Orders, payments, the wallet, an unfinished basket, cases and their
 * documents, everything they posted, and the enquiries they sent. Its own
 * module because the identity half in `export-bundle.ts` was already long, and
 * because these sections share one tension the other half does not: an order is
 * simultaneously the person's data and the shop's accounting record.
 *
 * ## History is read, never recomputed
 *
 * Every total here is the stored snapshot. A bundle that recalculated a
 * two-year-old order with today's tax rules would hand somebody a document that
 * disagrees with the invoice they were sent, and the invoice is the one that is
 * true.
 *
 * ## A payment is a reference and an amount
 *
 * This system never stores instrument data, and the export must not become the
 * first place it appears. What it carries is the provider's own reference — the
 * thing a support conversation needs — and never a token, a secret or anything
 * that could be replayed.
 *
 * ## Files travel by reference, not by value
 *
 * A case document is pointed at through the route that already guards it, so it
 * resolves for its owner and nobody else. Embedding bytes would make the bundle
 * enormous and would build a second, unguarded way to read a passport scan.
 */

const iso = (value: Date | null | undefined): string | null => value?.toISOString() ?? null;

/**
 * Who cancelled an order, read from the move written with its `cancelledAt`
 * (#312): the transition event whose time is that of the cancellation, in the
 * same transaction. Its `metadata.actor` names the kind; an order with no such
 * event, or one whose event names none, is `unknown`. Read here, in the kernel,
 * from the rows alone: the workflow that knows which states cancel is commerce's.
 */
function cancelledBy(order: {
  cancelledAt: Date | null;
  events: readonly { createdAt: Date; metadata: unknown }[];
}): string {
  if (!order.cancelledAt) return "unknown";
  const at = order.cancelledAt.getTime();
  let best: { gap: number; actor: unknown } | null = null;
  for (const event of order.events) {
    const meta =
      event.metadata && typeof event.metadata === "object" && !Array.isArray(event.metadata)
        ? (event.metadata as Record<string, unknown>)
        : null;
    if (!meta || typeof meta.transition !== "string") continue;
    const gap = Math.abs(event.createdAt.getTime() - at);
    if (gap <= 60_000 && (!best || gap < best.gap)) best = { gap, actor: meta.actor };
  }
  return typeof best?.actor === "string" ? best.actor : "unknown";
}

export async function buildRecordSections(user: {
  id: string;
  email: string | null;
  emailVerifiedAt: Date | null;
  phone?: string | null;
  phoneVerifiedAt?: Date | null;
  /** The person's own language, which their order's words are given in. */
  locale?: string | null;
}): Promise<Record<string, unknown>> {
  const sections: Record<string, unknown> = {};
  // A record is reached by an ADDRESS only where the account has one (M80
  // T80.16). `{ email: null }` would not be "none": it would be every record
  // whose address is empty, and those belong to other people.
  //
  // 🔒 And only where the account PROVED it (F-089). An operator may create an
  // account, or change its address, with an address nobody confirmed, and the
  // phone-code door signs such an account in without asking about it; matching
  // guest orders, submissions and download grants by that address handed
  // another person's records to whoever holds the account.
  const email = user.emailVerifiedAt ? user.email : null;
  // The same rule for a phone: a guest's enquiry that gave only a phone is
  // reached through the account's phone only once the account proved it.
  const verifiedPhone = user.phoneVerifiedAt ? (user.phone ?? null) : null;

  // --- orders -------------------------------------------------------------

  const orders = await prisma.order.findMany({
    // A guest order placed with this address and later claimed is theirs; one
    // that was never theirs matches neither clause.
    where: {
      OR: [
        { userId: user.id },
        ...(email ? [{ email }] : []),
        // A guest's order that gave only a phone (#68). Not one that gave an
        // email as well: that address says whose it is.
        ...(verifiedPhone ? [{ phone: verifiedPhone, userId: null, email: null }] : []),
      ],
    },
    orderBy: { createdAt: "asc" },
    include: {
      lines: true,
      events: { orderBy: { createdAt: "asc" } },
      shipments: { include: { items: true, events: { orderBy: { occurredAt: "asc" } } } },
      slotBooking: true,
      // The fiscal documents issued for the order (M40 T40.2a). They belong in
      // the export for the plain reason that they are the person's own records
      // — an invoice is the thing they would otherwise ask us to send them —
      // and they are RETAINED under a legal obligation rather than erased, so a
      // bundle that omitted them would understate what the instance still holds.
      legalDocuments: {
        include: { lines: { orderBy: { sortOrder: "asc" } } },
        orderBy: { issuedAt: "asc" },
      },
      // The returns raised against the order (M40 T40.1a). A person asking what
      // is held about them is asking about the return as much as about the
      // purchase — and the return is where the free text they wrote lives.
      claims: {
        include: { items: { include: { orderLine: true } }, reason: true },
        orderBy: { raisedAt: "asc" },
      },
      // Every attempt to send this person's money back (M50 T50.3, #667).
      // `refundedCents` above says how much came back and cannot say how many
      // times it was tried or what happened on the try that did not work —
      // which is the fact somebody chasing a refund actually needs, and the one
      // they would otherwise have to write in for.
      refundAttempts: { orderBy: { claimedAt: "asc" } },
      // Which coupon budget this order claimed, and whether it came back
      // (#829, W3.10). `couponCode` below says which code was applied and
      // cannot say whether the use was RELEASED — which is precisely the fact
      // behind "you have already used this one", and the one a person is
      // entitled to see the other side of.
      couponRedemptions: { include: { coupon: true }, orderBy: { heldAt: "asc" } },
    },
  });

  // The photographs a person sent with a return (#1022).
  //
  // They are not a column on the claim — they are `Attachment` rows, which no
  // Prisma relation reaches from here — so they are read once for every claim
  // in the bundle rather than per order. Before #1022 there was nothing to
  // read: the ids were counted and discarded, so a subject-access request
  // could not have named them.
  //
  // By NAME and DATE rather than by link, unlike a case document. "Files travel
  // by reference" above assumes a route that guards the file for its owner, and
  // a customer has no read of their own return evidence yet — so the export
  // says what is held instead of pointing at something that would 404.
  const claimIds = orders.flatMap((order) => order.claims.map((claim) => claim.id));
  const evidenceRows = await listAttachmentsForOwners(
    CLAIM_OWNER_TYPE,
    claimIds,
    CLAIM_EVIDENCE_GROUP,
  );
  const evidenceAssets = new Map(
    (await findAssetsByIds(evidenceRows.map((row) => row.assetId))).map((asset) => [
      asset.id,
      asset,
    ]),
  );
  const evidenceByClaim = new Map<string, { originalName: string; uploadedAt: string | null }[]>();
  for (const row of evidenceRows) {
    const asset = evidenceAssets.get(row.assetId);
    if (!asset) continue;
    evidenceByClaim.set(row.ownerId, [
      ...(evidenceByClaim.get(row.ownerId) ?? []),
      { originalName: asset.originalName, uploadedAt: iso(asset.createdAt) },
    ]);
  }

  // 🔒 Nothing an operator typed about an order leaves by this door (F-065,
  // found under #312). A transition stored the operator's note in an event's
  // `message`, or the transition's label when there was none, and an old row
  // cannot tell the two apart; `cancelReason` is what an operator types when the
  // shop cancels. So an event is given with the label the person's own order
  // tracker shows for it, in their language, and null for one the tracker does
  // not show; and the reason for a cancellation is given only where the person
  // cancelled themselves, since then the words are theirs.
  const locale = user.locale || (await getDefaultLocale());
  const eventLabel = (type: string): string | null => {
    const declared = customerVisibleOrderEntry("workflow", type);
    return declared ? resolveMessage(declared.labelKey, locale) : null;
  };
  const theirCancelReason = (order: (typeof orders)[number]): string | null =>
    order.cancelReason && order.cancelledAt && cancelledBy(order) === "customer"
      ? order.cancelReason
      : null;

  sections.orders = orders.map((order) => ({
    orderNumber: order.orderNumber,
    status: order.stateKey,
    currency: order.currency,
    // The stored snapshot, exactly. Nothing here is recalculated.
    totals: {
      subtotalCents: order.subtotalCents,
      discountCents: order.discountCents,
      shippingCents: order.shippingCents,
      netCents: order.netCents,
      vatCents: order.vatCents,
      totalCents: order.totalCents,
      refundedCents: order.refundedCents,
      walletAppliedCents: order.walletAppliedCents,
    },
    taxBreakdown: order.taxBreakdown,
    couponCode: order.couponCode,
    couponRedemptions: order.couponRedemptions.map((redemption) => ({
      code: redemption.coupon.code,
      status: redemption.status,
      heldAt: iso(redemption.heldAt),
      confirmedAt: iso(redemption.confirmedAt),
      releasedAt: iso(redemption.releasedAt),
    })),
    giftPackaging: order.giftPackaging,
    deliveryRequest: order.deliveryRequest,
    deliveryFormAnswers: order.deliveryFormAnswers,
    invoiceNumber: order.invoiceNumber,
    // Stored, immutable, and rendered from the DOCUMENT rather than recomputed
    // — the same values the customer was given when it was issued.
    returns: order.claims.map((claim) => ({
      claimNumber: claim.claimNumber,
      reason: claim.reason.name,
      state: claim.stateKey,
      note: claim.note,
      raisedAt: iso(claim.raisedAt),
      resolvedAt: iso(claim.resolvedAt),
      refundedMinor: claim.refundedMinor,
      evidence: evidenceByClaim.get(claim.id) ?? [],
      items: claim.items.map((item) => ({
        title: item.orderLine.title,
        requestedQty: item.requestedQty,
        acceptedQty: item.acceptedQty,
        outcome: item.outcome,
        // All three statements, because all three are about the person's own
        // return and they are entitled to see what was said about it.
        claimedReason: item.claimedReason,
        inspectedReason: item.inspectedReason,
        rejectedReason: item.rejectedReason,
        condition: item.condition,
      })),
    })),
    refundAttempts: order.refundAttempts.map((attempt) => ({
      amountMinor: attempt.amountMinor,
      currency: attempt.currencyCode,
      outcome: attempt.outcome,
      // What the gateway said, when it said no. Rendered because it is the
      // answer to "why has my money not come back", which is the person's own
      // question about their own refund.
      failureReason: attempt.failureReason,
      claimedAt: iso(attempt.claimedAt),
      answeredAt: iso(attempt.answeredAt),
      // `providerKey`, `providerRef`, `idempotencyKey` and — since M68 T68.1
      // (#677) — `refundRef` and `refundRefSource` are deliberately NOT here.
      // Which gateway the shop uses and what tokens were exchanged with it are
      // the instance's own arrangements, not facts about this person — the same
      // cut the documents below make when they render the buyer's identity and
      // not the seller's.
      //
      // The refund reference is the closest call of the five, because #677
      // justifies it partly by SUPPORT — "the customer says the refund never
      // arrived". It stays out all the same: it is the handle the SHOP uses to
      // ask the gateway a question, and a support agent quoting it to a
      // customer is a decision a person makes, not a field a bundle ships.
    })),
    documents: order.legalDocuments.map((document) => ({
      kind: document.kind,
      number: document.documentNumber,
      issuedAt: iso(document.issuedAt),
      effectiveAt: iso(document.effectiveAt),
      dueAt: iso(document.dueAt),
      currency: document.currency,
      totals: {
        netMinor: document.netMinor,
        taxMinor: document.taxMinor,
        grossMinor: document.grossMinor,
      },
      taxBreakdown: document.taxBreakdown,
      reverseCharge: document.reverseCharge,
      // The BUYER identity only. The seller's is the instance's own detail and
      // adding it here would put the company's registration numbers into every
      // customer's download for no purpose the customer has.
      billedTo: {
        name: document.buyerName,
        email: document.buyerEmail,
        phone: document.buyerPhone,
        address: document.buyerAddress,
        postalCode: document.buyerPostalCode,
        city: document.buyerCity,
        countryCode: document.buyerCountryCode,
        vatNumber: document.buyerVatNumber,
      },
      lines: document.lines.map((line) => ({
        title: line.title,
        reference: line.reference,
        quantity: line.quantity,
        unit: line.unit,
        unitPriceMinor: line.unitPriceMinor,
        netMinor: line.netMinor,
        taxMinor: line.taxMinor,
        grossMinor: line.grossMinor,
      })),
    })),
    consentAcceptedAt: iso(order.consentAcceptedAt),
    consentDocVersion: order.consentDocVersion,
    termsVersionId: order.termsVersionId,
    placedAt: iso(order.createdAt),
    paidAt: iso(order.paidAt),
    cancelledAt: iso(order.cancelledAt),
    // Only the person's own words, when it was they who cancelled (#312).
    cancelReason: theirCancelReason(order),
    // A reference and a provider name. Never instrument data — this system does
    // not hold any, and an export is not where it should first appear.
    payment: { provider: order.paymentProviderKey, reference: order.paymentIntentId },
    shipping: {
      methodTitle: order.shippingMethodTitle,
      courier: order.shippingCourier,
      trackingCode: order.trackingCode,
      estimatedDeliveryAt: iso(order.estimatedDeliveryAt),
      // The address as it was at the time, which is what was actually used.
      shipTo: order.shipTo,
      // WHEN the goods were handed over, and deliberately not to WHOM (M50
      // T50.7, #280). The same cut D50.7 makes on the order read, and it has to
      // be the same one: an export is a stronger disclosure than a screen, so a
      // name withheld from the page and written into the download would be the
      // decision reversed by the surface rather than by anybody. The recipient
      // is frequently a third party, and their name is their personal data
      // before it is a fact about this order.
      handedOverAt: iso(order.handedOverAt),
      slot: order.slotBooking
        ? { date: order.slotBooking.slotDate, releasedAt: iso(order.slotBooking.releasedAt) }
        : null,
    },
    lines: order.lines.map((line) => ({
      title: line.title,
      reference: line.reference,
      unitPriceCents: line.unitPriceCents,
      netCents: line.netCents,
      taxCents: line.taxCents,
      taxClassKey: line.taxClassKey,
      kind: line.kind,
    })),
    events: order.events.map((event) => ({
      type: event.type,
      label: eventLabel(event.type),
      at: iso(event.createdAt),
    })),
    // The carrier's label URL and the shop's own postage cost are the SHOP's
    // records about this parcel, not the customer's, and stay out.
    shipments: order.shipments.map((shipment) => ({
      carrier: shipment.carrierKey,
      status: shipment.status,
      trackingCode: shipment.trackingCode,
      trackingUrl: shipment.trackingUrl,
      shippedAt: iso(shipment.shippedAt),
      deliveredAt: iso(shipment.deliveredAt),
      items: shipment.items.map((item) => ({ quantity: item.quantity })),
      tracking: shipment.events.map((event) => ({
        status: event.status,
        description: event.description,
        location: event.location,
        occurredAt: iso(event.occurredAt),
      })),
    })),
  }));

  // --- payments -----------------------------------------------------------

  sections.payments = (
    await prisma.paymentTransaction.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "asc" },
    })
  ).map((row) => ({
    provider: row.providerKey,
    amountMinor: row.amountMinor,
    currencyCode: row.currencyCode,
    // The provider's and the bank's own references — what a dispute is argued
    // with. Neither can be replayed to move money.
    providerRef: row.providerRef,
    bankRef: row.bankRef,
    trackingCode: row.trackingCode,
    // The reason a payment was refused, which their own payments page shows them
    // (`rejectionReason`, `my-payments.service.ts`); for any other payment the
    // column is the shop's, and nothing on their pages shows it (#312).
    reason: row.status === "FAILED" ? row.reason : null,
    relatedType: row.relatedType,
    relatedId: row.relatedId,
    startedAt: iso(row.createdAt),
    confirmedAt: iso(row.confirmedAt),
    failedAt: iso(row.failedAt),
    cancelledAt: iso(row.cancelledAt),
  }));

  // --- the wallet ---------------------------------------------------------

  const wallets = await prisma.wallet.findMany({
    where: { ownerUserId: user.id },
    include: {
      ledger: { orderBy: { createdAt: "asc" } },
      deposits: { orderBy: { createdAt: "asc" } },
      holds: { orderBy: { createdAt: "asc" } },
    },
  });
  sections.wallets = wallets.map((wallet) => ({
    code: wallet.code,
    title: wallet.title,
    purpose: wallet.purpose,
    currencyCode: wallet.currencyCode,
    balanceMinor: wallet.balanceMinor,
    status: wallet.status,
    // That it is frozen and since when; what an operator wrote about it is not theirs.
    frozenAt: iso(wallet.frozenAt),
    isDefault: wallet.isDefault,
    openedAt: iso(wallet.createdAt),
    // A counterparty wallet and the operator who moved the money are somebody
    // ELSE's identity; the movement itself is this person's record.
    ledger: wallet.ledger.map((entry) => ({
      direction: entry.direction,
      amountMinor: entry.amountMinor,
      // What the entry is: its registered kind (M80 T80.3). The enum beside it
      // is null for every kind a module registered since 1.0, and reading it
      // here told a person nothing about those entries.
      kind: entry.kindKey ?? entry.kind,
      // Their own wallet page shows each entry's reason (`GET /me/wallets/{id}`),
      // an operator's adjustment included, so the copy gives it too (#312).
      reason: entry.reason,
      orderId: entry.orderId,
      feeMinor: entry.feeMinor,
      at: iso(entry.createdAt),
    })),
    deposits: wallet.deposits.map((deposit) => ({
      amountMinor: deposit.amountMinor,
      currencyCode: deposit.currencyCode,
      status: deposit.status,
      startedAt: iso(deposit.createdAt),
      paidAt: iso(deposit.paidAt),
    })),
    holds: wallet.holds.map((hold) => ({
      amountMinor: hold.amountMinor,
      status: hold.status,
      orderId: hold.orderId,
      placedAt: iso(hold.createdAt),
      resolvedAt: iso(hold.resolvedAt),
    })),
  }));

  // --- an unfinished basket -----------------------------------------------

  const carts = await prisma.cart.findMany({
    where: { userId: user.id },
    include: {
      lines: true,
      coupons: { include: { coupon: true } },
      giftPackagingChoice: { include: { option: { select: { key: true, name: true } } } },
    },
  });
  // `Cart.token` is the credential that reaches a guest basket. It is not a
  // fact about the person and it never appears here.
  sections.carts = carts.map((cart) => ({
    note: cart.note,
    giftPackaging: cart.giftPackaging,
    // Which wrapping the basket chose, by the shop's key and name.
    giftPackagingChoice: cart.giftPackagingChoice.map((choice) => ({
      key: choice.option.key,
      name: choice.option.name,
      chosenAt: iso(choice.createdAt),
    })),
    startedAt: iso(cart.createdAt),
    updatedAt: iso(cart.updatedAt),
    lines: cart.lines.map((line) => ({
      productEntryId: line.productEntryId,
      unitPriceCents: line.unitPriceCents,
      addedAt: iso(line.createdAt),
      // Set aside for later rather than in the basket.
      saved: line.saved,
    })),
    coupons: cart.coupons.map((applied) => ({
      code: applied.coupon.code,
      appliedAt: iso(applied.appliedAt),
    })),
  }));

  // --- warranties -----------------------------------------------------------

  /**
   * Cover this person registered (M67 T67.6, #252).
   *
   * Matched on the ACCOUNT or on the address, because a guest checkout has no
   * user and a warranty a guest registered is still theirs — excluding it would
   * withhold exactly the record most likely to be asked for.
   *
   * 🔒 The serial is included and the provenance is not: `acquiredAt`,
   * `acquisitionCostMinor` and `condition` are the shop's own record of what it
   * paid and what state the piece was in, and cost above all is the shop's
   * buying price. The person is told what they are covered for and until when.
   */
  const warranties = await prisma.warrantyRegistration.findMany({
    where: { OR: [{ userId: user.id }, ...(email ? [{ email }] : [])] },
    orderBy: { registeredAt: "asc" },
    select: {
      startsAt: true,
      endsAt: true,
      months: true,
      registeredAt: true,
      inventoryItem: { select: { serial: true } },
      order: { select: { orderNumber: true } },
    },
  });
  sections.warranties = warranties.map((warranty) => ({
    serial: warranty.inventoryItem.serial,
    orderNumber: warranty.order.orderNumber,
    coverStartsAt: iso(warranty.startsAt),
    coverEndsAt: iso(warranty.endsAt),
    months: warranty.months,
    registeredAt: iso(warranty.registeredAt),
  }));

  // --- cases --------------------------------------------------------------

  const cases = await prisma.case.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: "asc" },
    include: {
      documents: { orderBy: { createdAt: "asc" } },
      events: { orderBy: { createdAt: "asc" } },
    },
  });
  sections.cases = cases.map((record) => ({
    trackingCode: record.trackingCode,
    status: record.status,
    // What they filled in, as they filled it in.
    data: record.data,
    submittedAt: iso(record.submittedAt),
    openedAt: iso(record.createdAt),
    // By REFERENCE, through the route that already guards it. The file is
    // fetched by first minting a single-use, IP-bound grant at the sibling
    // `/download-token` route, and that mint is where ownership is decided — so
    // this path resolves for its owner and for nobody else. Embedding a
    // passport scan would build a second, unguarded way to read one.
    documents: record.documents.map((document) => ({
      type: document.type,
      status: document.status,
      reviewerNote: document.reviewerNote,
      reviewedAt: iso(document.reviewedAt),
      uploadedAt: iso(document.createdAt),
      downloadPath: `/me/cases/${record.id}/documents/${document.id}/download`,
    })),
    // The actor on a case event is often an operator, and naming them would put
    // somebody else's identity in this file.
    events: record.events.map((event) => ({
      type: event.type,
      fromStatus: event.fromStatus,
      toStatus: event.toStatus,
      note: event.note,
      at: iso(event.createdAt),
    })),
  }));

  // --- what they posted ---------------------------------------------------

  const posts = await prisma.ugcPost.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: "asc" },
  });
  sections.posts = posts.map((post) => ({
    entryId: post.entryId,
    rating: post.rating,
    title: post.title,
    body: post.bodySource,
    isPrivate: post.isPrivate,
    // The moderation OUTCOME is a decision made about them, so it is theirs to
    // see. The moderator is not.
    moderationNote: post.moderationNote,
    moderatedAt: iso(post.moderatedAt),
    // What they gave as their own contact details when posting.
    authorName: post.authorName,
    authorEmail: post.authorEmail,
    authorMobile: post.authorMobile,
    authorCountry: post.authorCountry,
    ipAddress: post.ip,
    userAgent: post.userAgent,
    postedAt: iso(post.createdAt),
    editedAt: iso(post.editedAt),
    deletedAt: iso(post.deletedAt),
  }));

  sections.reactions = (
    await prisma.ugcReaction.findMany({ where: { userId: user.id }, orderBy: { createdAt: "asc" } })
  ).map((row) => ({ postId: row.postId, value: row.value, at: iso(row.createdAt) }));

  sections.reportsMade = (
    await prisma.ugcReport.findMany({
      where: { reporterId: user.id },
      orderBy: { createdAt: "asc" },
    })
  ).map((row) => ({ postId: row.postId, reason: row.reason, at: iso(row.createdAt) }));

  // Since M44 T44.3b a saved article is a `favourite` relation. The SECTION
  // keeps its name and its shape — an export a person already downloaded and
  // one they download tomorrow should describe the same thing the same way,
  // whatever the storage did in between.
  sections.savedArticles = (
    await prisma.userRelation.findMany({
      where: { userId: user.id, targetType: "entry", type: "favourite" },
      orderBy: { createdAt: "asc" },
    })
  ).map((row) => ({ entryId: row.targetId, savedAt: iso(row.createdAt) }));

  // What this account has READ (M44 T44.1a). Only the signed-in rows exist to
  // export: an anonymous read carries no identifier a request could be matched
  // to, by construction, so there is nothing of theirs to find.
  //
  // The entry id and the moment, and nothing else. The deduplication key is
  // `u:<their own id>` and the window start is an implementation detail of how
  // the count is taken — neither tells the person anything about themselves.
  sections.contentRead = (
    await prisma.entryVisit.findMany({
      where: { userId: user.id },
      orderBy: { visitedAt: "asc" },
    })
  ).map((row) => ({ entryId: row.entryId, locale: row.locale, readAt: iso(row.visitedAt) }));

  // The searches they kept (M66 T66.4). Rendered in FULL — the name they gave
  // it and the filters they chose — because summarising it would be answering
  // "what are you looking for" with a count. That is precisely the question
  // this section exists to answer honestly.
  sections.savedSearches = (
    await prisma.savedSearch.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "asc" },
    })
  ).map((row) => ({
    name: row.name,
    searches: row.typeKey,
    filters: row.filters,
    savedAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  }));

  // --- what they sent us --------------------------------------------------

  const submissions = await prisma.formSubmission.findMany({
    // A guest's lead is theirs by a verified address or a verified phone only.
    where: {
      OR: [
        { userId: user.id },
        ...(email ? [{ contactEmail: email }] : []),
        ...(verifiedPhone ? [{ contactPhone: verifiedPhone }] : []),
      ],
    },
    orderBy: { createdAt: "asc" },
    include: { form: true, replies: { orderBy: { createdAt: "asc" } } },
  });
  sections.enquiries = submissions.map((submission) => ({
    form: submission.form.title,
    formSlug: submission.form.slug,
    contactName: submission.contactName,
    contactEmail: submission.contactEmail,
    contactPhone: submission.contactPhone,
    answers: submission.valuesJson,
    status: submission.status,
    sentAt: iso(submission.createdAt),
    ipAddress: submission.ipAddress,
    userAgent: submission.userAgent,
    // A reply is a message sent TO them. Which operator wrote it is not.
    replies: submission.replies.map((reply) => ({
      body: reply.body,
      at: iso(reply.createdAt),
    })),
  }));

  sections.fileRequests = (
    email
      ? await prisma.downloadGrant.findMany({ where: { email }, orderBy: { createdAt: "asc" } })
      : []
  ).map((grant) => ({
    entryId: grant.entryId,
    fieldKey: grant.fieldKey,
    itemIndex: grant.itemIndex,
    name: grant.name,
    email: grant.email,
    formData: grant.formData,
    requestedFrom: grant.requestIp,
    requestedAt: iso(grant.createdAt),
    expiresAt: iso(grant.expiresAt),
    usedAt: iso(grant.usedAt),
    usedCount: grant.usedCount,
  }));

  // How far they got through the first-run tour (M62b T62.7). The step KEY, not
  // the entry id: the key is the durable identity of a step and the id is
  // per-locale and re-minted on re-authoring, so an export taken today and one
  // taken after the tour was rewritten describe the same completions.
  sections.onboarding = (
    await prisma.onboardingProgress.findMany({
      where: { userId: user.id },
      orderBy: { completedAt: "asc" },
    })
  ).map((row) => ({ step: row.stepKey, completedAt: iso(row.completedAt) }));

  // Where an editor has placed this person on a curated rail (M52 T52.4). The
  // collection and the position, and nothing about the rail's OTHER members:
  // this is one person's export, and the neighbours on a rail are other
  // people's placements rather than facts about this one.
  sections.curatedPlacements = (
    await prisma.collectionItem.findMany({
      where: { userId: user.id },
      include: { collection: { select: { key: true, title: true } } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    })
  ).map((item) => ({
    collectionKey: item.collection.key,
    collectionTitle: item.collection.title,
    position: item.position,
    placedAt: iso(item.createdAt),
  }));

  return sections;
}
