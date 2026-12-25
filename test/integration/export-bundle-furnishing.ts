import { randomUUID } from "node:crypto";
import { prisma, seedClaimWorkflowForTest } from "../helpers/db.js";
import { sectionOf } from "../../src/services/privacy/export-sections.js";
import { makeCoupon } from "../helpers/coupons.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";

/**
 * One row factory per model the export bundle claims to render (#693).
 *
 * ## Why a registry and not a fixture function
 *
 * `export-bundle.test.ts` asserted that every **section** named in `sectionOf()`
 * exists in a built bundle. There are 69 models and 30 sections, so 39 models
 * rode along on a sibling's section being present: `orders` alone stands for
 * twelve, and a bundle rendering `Order` and silently dropping `Claim`,
 * `Shipment` and `SlotBooking` passed.
 *
 * A section is a container. What a person is owed is the ROWS, and the only way
 * to ask about a row is to write one and look for it.
 *
 * ## The witness
 *
 * Every factory writes at least one row carrying a string that appears nowhere
 * else, and returns it. The assertion is that the witness appears in **that
 * model's own section** of the bundle — not anywhere in the document, because a
 * row rendered into the wrong section is also a defect and a document-wide
 * search would call it a pass.
 *
 * ## `OWED` is part of the guard, not an excuse beside it
 *
 * A model with no factory is not silently skipped: it must be named in
 * {@link OWED} with the reason, and the guard's own failure message states how
 * many of the 69 are furnished and where the remainder are listed. A subset
 * nobody can see from the output is the same green this whole branch is about.
 */

export interface FurnishContext {
  userId: string;
  email: string;
  /** Unique to this run, so no witness can collide with another test's rows. */
  tag: string;
  /** Lazily-built roots, shared between factories that need the same one. */
  cache: Map<string, unknown>;
}

export interface Furnishing {
  /** Writes at least one row of this model for the subject, and returns its witness. */
  furnish: (ctx: FurnishContext) => Promise<string>;
  /** How the witness is recognised in the bundle, for the failure message. */
  witnessedBy: string;
}

const witness = (ctx: FurnishContext, label: string) => `W-${label}-${ctx.tag}`;

async function once<T>(ctx: FurnishContext, key: string, build: () => Promise<T>): Promise<T> {
  if (!ctx.cache.has(key)) ctx.cache.set(key, await build());
  return ctx.cache.get(key) as T;
}

/* -------------------------------------------------------------------------- */
/*  Roots — built once per subject and shared                                   */
/* -------------------------------------------------------------------------- */

async function organization(ctx: FurnishContext) {
  return once(ctx, "organization", async () =>
    prisma.organization.findUniqueOrThrow({ where: { id: "org_root" } }),
  );
}

async function contentType(ctx: FurnishContext) {
  return once(ctx, "contentType", async () =>
    prisma.contentType.upsert({
      where: { key: "article" },
      update: {},
      create: { key: "article", name: "Article", kind: "COLLECTION" },
    }),
  );
}

async function entry(ctx: FurnishContext) {
  return once(ctx, "entry", async () => {
    const type = await contentType(ctx);
    return prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: `Piece ${ctx.tag}`,
        slug: `piece-${ctx.tag}`,
        urlEncode: `piece-${ctx.tag}`,
        status: "PUBLISHED",
        data: { price_cents: 1000, availability: "in_stock" },
      },
    });
  });
}

async function order(ctx: FurnishContext) {
  return once(ctx, "order", async () =>
    prisma.order.create({
      data: {
        orderNumber: `EXP-${ctx.tag}`,
        userId: ctx.userId,
        email: ctx.email,
        currency: "EUR",
        subtotalCents: 1000,
        totalCents: 1220,
        netCents: 1000,
        vatCents: 220,
        paymentStatus: "PAID",
      },
    }),
  );
}

async function orderLine(ctx: FurnishContext) {
  return once(ctx, "orderLine", async () => {
    const parent = await order(ctx);
    return prisma.orderLine.create({
      data: {
        orderId: parent.id,
        title: witness(ctx, "OrderLine"),
        // 137 of them, of which 136 ship — see `ShipmentItem` below, which has
        // no value of its own to be recognised by and borrows this difference.
        quantity: 137,
        unitPriceCents: 1000,
      },
    });
  });
}

async function cart(ctx: FurnishContext) {
  return once(ctx, "cart", async () =>
    prisma.cart.create({
      data: {
        userId: ctx.userId,
        token: `cart-${ctx.tag}`,
        // `Cart.token` is the credential that reaches a basket and is deliberately
        // never exported, so the note the customer typed is what identifies it.
        note: witness(ctx, "Cart"),
      },
    }),
  );
}

async function shipment(ctx: FurnishContext) {
  return once(ctx, "shipment", async () => {
    const parent = await order(ctx);
    return prisma.shipment.create({
      data: { orderId: parent.id, carrierKey: witness(ctx, "Shipment") },
    });
  });
}

async function wallet(ctx: FurnishContext) {
  return once(ctx, "wallet", async () => {
    await prisma.currency.upsert({
      where: { code: "EUR" },
      update: {},
      create: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    return prisma.wallet.create({
      data: {
        ownerUserId: ctx.userId,
        code: `w-${ctx.tag}`,
        title: witness(ctx, "Wallet"),
        currencyCode: "EUR",
      },
    });
  });
}

async function delivery(ctx: FurnishContext) {
  return once(ctx, "delivery", async () =>
    prisma.notificationDelivery.create({
      data: {
        userId: ctx.userId,
        eventKey: witness(ctx, "NotificationDelivery"),
        channelType: "EMAIL_SMTP",
        audience: "USER",
        recipient: ctx.email,
      },
    }),
  );
}

async function digestWindow(ctx: FurnishContext) {
  return once(ctx, "digestWindow", async () =>
    prisma.notificationDigestWindow.create({
      data: {
        userId: ctx.userId,
        groupKey: witness(ctx, "NotificationDigestWindow"),
        channelKind: "email",
        closesAt: new Date(Date.now() + 3_600_000),
      },
    }),
  );
}

async function ugcPost(ctx: FurnishContext) {
  return once(ctx, "ugcPost", async () => {
    const target = await entry(ctx);
    return prisma.ugcPost.create({
      data: {
        kind: "COMMENT",
        entryId: target.id,
        userId: ctx.userId,
        bodySource: witness(ctx, "UgcPost"),
        bodyHtml: `<p>${witness(ctx, "UgcPost")}</p>`,
      },
    });
  });
}

async function form(ctx: FurnishContext) {
  return once(ctx, "form", async () =>
    prisma.form.create({
      data: { slug: `enquiry-${ctx.tag}`, title: `Enquiry ${ctx.tag}` },
    }),
  );
}

async function submission(ctx: FurnishContext) {
  return once(ctx, "submission", async () => {
    const parent = await form(ctx);
    return prisma.formSubmission.create({
      data: {
        formId: parent.id,
        userId: ctx.userId,
        contactEmail: ctx.email,
        valuesJson: { message: witness(ctx, "FormSubmission") },
      },
    });
  });
}

async function supportCase(ctx: FurnishContext) {
  return once(ctx, "case", async () => {
    const type = await contentType(ctx);
    return prisma.case.create({
      data: {
        userId: ctx.userId,
        contentTypeId: type.id,
        trackingCode: witness(ctx, "Case"),
      },
    });
  });
}

async function asset(ctx: FurnishContext) {
  return once(ctx, "asset", async () =>
    prisma.asset.create({
      data: {
        kind: "RAW",
        storageKey: `k/${ctx.tag}.pdf`,
        mimeType: "application/pdf",
        sizeBytes: 128,
        originalName: `${witness(ctx, "CaseDocument")}.pdf`,
        checksum: `sum-${ctx.tag}`,
      },
    }),
  );
}

async function productUnit(ctx: FurnishContext) {
  return once(ctx, "productUnit", async () => {
    const unit = await prisma.unitOfMeasure.findFirstOrThrow();
    return prisma.productUnit.create({
      data: {
        organizationId: "org_root",
        translationGroupId: `tg-${ctx.tag}`,
        code: witness(ctx, "StockWaitlistEntry"),
        unitOfMeasureId: unit.id,
      },
    });
  });
}

async function role(ctx: FurnishContext) {
  return once(ctx, "role", async () =>
    prisma.role.create({
      data: { key: `role-${ctx.tag}`, name: witness(ctx, "RoleAssignment") },
    }),
  );
}

async function membershipPlan(ctx: FurnishContext) {
  return once(ctx, "membershipPlan", async () => {
    const category = await prisma.membershipPlanCategory.create({
      data: { key: `cat-${ctx.tag}`, name: `Category ${ctx.tag}` },
    });
    return prisma.membershipPlan.create({
      data: {
        key: `plan-${ctx.tag}`,
        name: witness(ctx, "Subscription"),
        categoryId: category.id,
        volumeType: "QUOTA",
        quotaAmount: 10,
        quotaUnit: "download",
      },
    });
  });
}

async function subscription(ctx: FurnishContext) {
  return once(ctx, "subscription", async () => {
    const plan = await membershipPlan(ctx);
    return prisma.subscription.create({
      data: {
        userId: ctx.userId,
        planId: plan.id,
        planCategoryId: plan.categoryId,
        startsAt: new Date(),
        source: "GRANTED",
        status: "ACTIVE",
        quotaRemaining: 10,
        grantReason: witness(ctx, "Subscription"),
      },
    });
  });
}

async function legalDocument(ctx: FurnishContext) {
  return once(ctx, "legalDocument", async () => {
    const [parent, series] = [await order(ctx), await prisma.numberingSeries.findFirstOrThrow()];
    const now = new Date();
    return prisma.legalDocument.create({
      data: {
        kind: "INVOICE",
        seriesId: series.id,
        periodKey: "2026",
        number: 1,
        documentNumber: witness(ctx, "LegalDocument"),
        issuedAt: now,
        effectiveAt: now,
        documentedAt: now,
        dueAt: now,
        sellerLegalName: "Seller",
        currency: "EUR",
        netMinor: 1000,
        taxMinor: 220,
        grossMinor: 1220,
        taxBreakdown: [],
        jurisdictions: [],
        contentHash: `hash-${ctx.tag}`,
        hashVersion: 1,
        orderId: parent.id,
        buyerEmail: ctx.email,
      },
    });
  });
}

async function claim(ctx: FurnishContext) {
  return once(ctx, "claim", async () => {
    await seedClaimWorkflowForTest();
    const parent = await order(ctx);
    const reason = await prisma.claimReason.findFirstOrThrow();
    const state = await prisma.claimState.findFirstOrThrow({ where: { isInitial: true } });
    return prisma.claim.create({
      data: {
        claimNumber: witness(ctx, "Claim"),
        orderId: parent.id,
        userId: ctx.userId,
        email: ctx.email,
        reasonKey: reason.key,
        stateKey: state.key,
      },
    });
  });
}

/* -------------------------------------------------------------------------- */
/*  The registry                                                                */
/* -------------------------------------------------------------------------- */

export const FURNISHES: Record<string, Furnishing> = {
  /* --- the subject and what is attached straight to them ------------------ */

  User: {
    witnessedBy: "the `username`, which the profile section renders verbatim",
    furnish: async (ctx) => {
      const value = witness(ctx, "User").toLowerCase();
      await prisma.user.update({ where: { id: ctx.userId }, data: { username: value } });
      return value;
    },
  },
  Address: {
    witnessedBy: "the street line, `address1`",
    furnish: async (ctx) => {
      const value = witness(ctx, "Address");
      await prisma.address.create({
        data: {
          userId: ctx.userId,
          firstName: "Sara",
          lastName: "Ahmadi",
          address1: value,
          city: "Milan",
          zip: "20100",
          countryCode: "IT",
        },
      });
      return value;
    },
  },
  UserPhone: {
    witnessedBy: "the number itself, `number`",
    furnish: async (ctx) => {
      // The witness has to BE a valid E.164 number, because the storage form is
      // the only form this column ever holds — so it is built from the run's
      // tag digits rather than from the tag's text.
      const value = `+3934${witness(ctx, "UserPhone").replace(/\D/g, "").slice(0, 8).padEnd(8, "0")}`;
      await prisma.userPhone.create({
        data: { userId: ctx.userId, number: value, label: "Mobile", isPrimary: true },
      });
      return value;
    },
  },
  CustomerTaxProfile: {
    witnessedBy: "`businessName`",
    furnish: async (ctx) => {
      const value = witness(ctx, "CustomerTaxProfile");
      await prisma.customerTaxProfile.create({
        data: { userId: ctx.userId, isBusiness: true, businessName: value },
      });
      return value;
    },
  },
  PublicProfile: {
    witnessedBy: "`displayName`",
    furnish: async (ctx) => {
      const value = witness(ctx, "PublicProfile");
      await prisma.publicProfile.create({
        data: { userId: ctx.userId, handle: `h-${ctx.tag}`, displayName: value },
      });
      return value;
    },
  },
  NewsletterSubscriber: {
    witnessedBy:
      "the subscribed address — its own, not the account's, so the waitlist row\n      beside it in the same section cannot stand in for it",
    furnish: async (ctx) => {
      const value = `${witness(ctx, "NewsletterSubscriber").toLowerCase()}@example.test`;
      await prisma.newsletterSubscriber.create({
        data: {
          email: value,
          userId: ctx.userId,
          consentStatus: "SUBSCRIBED",
          confirmationToken: `c-${ctx.tag}`,
          unsubscribeToken: `u-${ctx.tag}`,
        },
      });
      return value;
    },
  },
  ExternalIdentity: {
    witnessedBy: "the provider's id for the person (`subject`)",
    furnish: async (ctx) => {
      const value = witness(ctx, "ExternalIdentity");
      await prisma.externalIdentity.create({
        data: {
          userId: ctx.userId,
          provider: "fixture_messenger",
          subject: value,
          verifiedAt: new Date(),
        },
      });
      return value;
    },
  },
  WebAuthnCredential: {
    witnessedBy: "the passkey's `label`",
    furnish: async (ctx) => {
      const value = witness(ctx, "WebAuthnCredential");
      await prisma.webAuthnCredential.create({
        data: {
          userId: ctx.userId,
          credentialId: `cred-${ctx.tag}`,
          publicKey: `key-${ctx.tag}`,
          label: value,
        },
      });
      return value;
    },
  },
  TrustedDevice: {
    witnessedBy: "the device `label`",
    furnish: async (ctx) => {
      const value = witness(ctx, "TrustedDevice");
      await prisma.trustedDevice.create({
        data: {
          userId: ctx.userId,
          tokenHash: `dev-${ctx.tag}`,
          label: value,
          expiresAt: new Date(Date.now() + 86_400_000),
        },
      });
      return value;
    },
  },
  RefreshToken: {
    witnessedBy: "the session's `userAgent`",
    furnish: async (ctx) => {
      const value = witness(ctx, "RefreshToken");
      await prisma.refreshToken.create({
        data: {
          userId: ctx.userId,
          tokenHash: `rt-${ctx.tag}`,
          expiresAt: new Date(Date.now() + 86_400_000),
          ipAddress: "10.0.0.1",
          userAgent: value,
        },
      });
      return value;
    },
  },
  UserNotification: {
    witnessedBy: "the notification `title`",
    furnish: async (ctx) => {
      const value = witness(ctx, "UserNotification");
      await prisma.userNotification.create({
        data: { userId: ctx.userId, kind: "order", title: value, body: "…" },
      });
      return value;
    },
  },
  SavedView: {
    witnessedBy: "the view `name`",
    furnish: async (ctx) => {
      const value = witness(ctx, "SavedView");
      await prisma.savedView.create({
        data: { ownerId: ctx.userId, resource: "orders", name: value, query: {} },
      });
      return value;
    },
  },
  ExportColumnPreset: {
    witnessedBy: "the preset `name`",
    furnish: async (ctx) => {
      const value = witness(ctx, "ExportColumnPreset");
      await prisma.exportColumnPreset.create({
        data: { ownerId: ctx.userId, exporterKey: "orders", name: value, columnKeys: ["id"] },
      });
      return value;
    },
  },
  DashboardWidget: {
    witnessedBy: "the widget key",
    furnish: async (ctx) => {
      const value = witness(ctx, "DashboardWidget");
      await prisma.dashboardWidget.create({
        data: { adminId: ctx.userId, widgetKey: value, size: "SMALL" },
      });
      return value;
    },
  },
  DataExportRequest: {
    witnessedBy: "the address it was requested from, `requestedIp`",
    furnish: async (ctx) => {
      const value = "198.51.100.77";
      await prisma.dataExportRequest.create({
        data: { userId: ctx.userId, requestedIp: value },
      });
      return value;
    },
  },
  PaymentMandate: {
    witnessedBy: "the provider key, which the stored-card section renders",
    furnish: async (ctx) => {
      const value = witness(ctx, "PaymentMandate");
      await prisma.paymentMandate.create({
        data: { userId: ctx.userId, providerKey: value, providerToken: `tok-${ctx.tag}` },
      });
      return value;
    },
  },
  PushSubscription: {
    witnessedBy:
      "the device `label`. NOT the endpoint: that is the capability to push to the\n      browser and the bundle withholds it deliberately",
    furnish: async (ctx) => {
      const value = witness(ctx, "PushSubscription");
      await prisma.pushSubscription.create({
        data: {
          userId: ctx.userId,
          endpoint: `https://push.example/${ctx.tag}`,
          p256dh: "p",
          auth: "a",
          label: value,
        },
      });
      return value;
    },
  },
  NotificationPreference: {
    witnessedBy: "the preference `groupKey`",
    furnish: async (ctx) => {
      const value = witness(ctx, "NotificationPreference");
      await prisma.notificationPreference.create({
        data: { userId: ctx.userId, groupKey: value, channelKind: "email", enabled: true },
      });
      return value;
    },
  },
  SavedSearch: {
    // 🔴 The NAME the person gave it, because that is the part they would
    // recognise — and a section that rendered only a count would be answering
    // "what are you looking for" with a number, which is the one question this
    // section exists to answer honestly (M66 T66.4).
    witnessedBy: "the name the visitor gave the search",
    furnish: async (ctx) => {
      const name = `Kept search ${ctx.userId.slice(-6)}`;
      await prisma.savedSearch.create({
        data: { userId: ctx.userId, name, typeKey: "article", filters: {} },
      });
      return name;
    },
  },
  UserRelation: {
    witnessedBy: "the related target's id",
    furnish: async (ctx) => {
      const target = await entry(ctx);
      await prisma.userRelation.create({
        data: {
          userId: ctx.userId,
          targetType: "entry",
          targetId: target.id,
          // `favourite` since M44 T44.3b — the section kept its name, and a
          // relation of any other type is not a saved article.
          type: "favourite",
        },
      });
      return target.id;
    },
  },

  /* --- rows found by the subject's EMAIL rather than their id ------------- */

  LoginAttempt: {
    witnessedBy:
      "the `userAgent` the attempt was made from — the feed renders the browser\n      and the outcome, never the method",
    furnish: async (ctx) => {
      const value = witness(ctx, "LoginAttempt");
      await prisma.loginAttempt.create({
        data: {
          email: ctx.email,
          userId: ctx.userId,
          success: true,
          method: "password",
          context: "customer",
          ipAddress: "203.0.113.7",
          userAgent: value,
        },
      });
      return value;
    },
  },

  /* --- the order, and everything filed beside it -------------------------- */

  // M67 T67.6 — the piece's SERIAL is the witness, and that is the point: the
  // bundle must show a person what they are covered for. The provenance beside
  // it — what the shop paid, what condition it was in — must not appear, and
  // the section builder is what keeps it out.
  WarrantyRegistration: {
    witnessedBy: "the covered piece's `serial`",
    furnish: async (ctx) => {
      const parent = await order(ctx);
      const value = witness(ctx, "WarrantyRegistration");
      const unit = await prisma.productUnit.create({
        data: {
          organizationId: ROOT_ORGANIZATION_ID,
          translationGroupId: `wr-${ctx.tag}`,
          unitOfMeasureId: (
            await prisma.unitOfMeasure.findFirstOrThrow({ where: { key: "piece" } })
          ).id,
        },
      });
      const item = await prisma.inventoryItem.create({
        data: { productUnitId: unit.id, organizationId: ROOT_ORGANIZATION_ID, serial: value },
      });
      await prisma.warrantyRegistration.create({
        data: {
          organizationId: ROOT_ORGANIZATION_ID,
          inventoryItemId: item.id,
          orderId: parent.id,
          userId: ctx.userId,
          email: ctx.email,
          startsAt: new Date("2026-01-01"),
          endsAt: new Date("2027-01-01"),
          months: 12,
        },
      });
      return value;
    },
  },
  Order: {
    witnessedBy: "the `orderNumber`",
    furnish: async (ctx) => (await order(ctx)).orderNumber,
  },
  OrderLine: {
    witnessedBy: "the line `title`",
    furnish: async (ctx) => (await orderLine(ctx)).title,
  },
  CouponRedemption: {
    // #829. Like `CartCoupon`, the row itself is foreign keys and dates, so the
    // witness is the CODE it points at — which is also what the `orders`
    // section renders, so a redemption filed under the wrong order would be
    // caught here as a missing value rather than a wrong one.
    witnessedBy: "the redeemed coupon's `code`",
    furnish: async (ctx) => {
      const parent = await order(ctx);
      const code = witness(ctx, "CouponRedemption");
      const coupon = await makeCoupon({ data: { code, rules: [] } });
      await prisma.couponRedemption.create({
        data: {
          couponId: coupon.id,
          rulebookId: coupon.rulebookId,
          orderId: parent.id,
          userId: ctx.userId,
          status: "CONFIRMED",
          confirmedAt: new Date(),
        },
      });
      return code;
    },
  },
  OrderEvent: {
    witnessedBy: "the event `type`",
    furnish: async (ctx) => {
      const parent = await order(ctx);
      const value = witness(ctx, "OrderEvent");
      await prisma.orderEvent.create({ data: { orderId: parent.id, type: value } });
      return value;
    },
  },
  Shipment: {
    witnessedBy: "the `carrierKey` snapshot",
    furnish: async (ctx) => (await shipment(ctx)).carrierKey!,
  },
  ShipmentItem: {
    witnessedBy:
      'the rendered fragment `"quantity":136` — the row is exported as a bare quantity and\n' +
      "      nothing else, so a partial shipment (136 of the line's 137) is the only thing about it\n" +
      "      that no sibling in `orders` can also produce. Its title would have been the ORDER\n" +
      "      LINE's, which the same section renders anyway — a witness that would have passed with\n" +
      "      shipment items dropped entirely.",
    furnish: async (ctx) => {
      const [parcel, line] = [await shipment(ctx), await orderLine(ctx)];
      await prisma.shipmentItem.create({
        data: { shipmentId: parcel.id, orderLineId: line.id, quantity: 136 },
      });
      return '"quantity":136';
    },
  },
  TrackingEvent: {
    witnessedBy: "the tracking `status`",
    furnish: async (ctx) => {
      const parcel = await shipment(ctx);
      const value = witness(ctx, "TrackingEvent");
      await prisma.trackingEvent.create({
        data: { shipmentId: parcel.id, status: value, occurredAt: new Date() },
      });
      return value;
    },
  },
  OrderRefundAttempt: {
    witnessedBy:
      "the `failureReason` the gateway gave — the attempt's id, provider key and\n      idempotency key are all deliberately withheld",
    furnish: async (ctx) => {
      const parent = await order(ctx);
      const row = await prisma.orderRefundAttempt.create({
        data: {
          orderId: parent.id,
          amountMinor: 100,
          currencyCode: "EUR",
          refundedBeforeMinor: 0,
          providerKey: "stripe",
          providerRef: `re-${ctx.tag}`,
          idempotencyKey: `idem-${ctx.tag}`,
          failureReason: witness(ctx, "OrderRefundAttempt"),
        },
      });
      return row.failureReason!;
    },
  },

  /* --- the cart ----------------------------------------------------------- */

  Cart: {
    witnessedBy:
      "the delivery `note` the customer typed — the row's id and its token are both\n      withheld on purpose",
    furnish: async (ctx) => (await cart(ctx)).note!,
  },
  CartLine: {
    witnessedBy:
      "the `productEntryId` of the product the line points at — the line carries no text\n      of its own, and the id is what the section renders",
    furnish: async (ctx) => {
      const [basket, product] = [await cart(ctx), await entry(ctx)];
      await prisma.cartLine.create({
        data: {
          cartId: basket.id,
          productEntryId: product.id,
          quantity: 1,
          unitPriceCents: 1000,
        },
      });
      return product.id;
    },
  },
  CartGiftPackaging: {
    witnessedBy:
      "the `name` of the wrapping the basket chose — the choice carries no text of its\n      own, and the section renders the option it names by its key and name",
    furnish: async (ctx) => {
      const basket = await cart(ctx);
      const name = witness(ctx, "CartGiftPackaging");
      const option = await prisma.giftPackagingOption.create({
        data: { key: `wrap-${ctx.tag}`.toLowerCase(), name },
      });
      await prisma.cartGiftPackaging.create({ data: { cartId: basket.id, optionId: option.id } });
      return name;
    },
  },

  /* --- notifications ------------------------------------------------------ */

  NotificationDelivery: {
    witnessedBy: "the delivery `eventKey`",
    furnish: async (ctx) => (await delivery(ctx)).eventKey,
  },
  NotificationDigestWindow: {
    witnessedBy: "the window `groupKey`",
    furnish: async (ctx) => (await digestWindow(ctx)).groupKey,
  },
  NotificationDigestItem: {
    witnessedBy:
      'the rendered fragment `"waiting":3`. A pending digest is exported as a COUNT — its\n      items are summarised deliberately, because each one has its own delivery row already',
    furnish: async (ctx) => {
      const [window, sent] = [await digestWindow(ctx), await delivery(ctx)];
      // THREE, because the window renders `waiting: <count>` and nothing about
      // the items themselves. One item would be witnessed by `"waiting":1`,
      // which is a number a future default could produce by accident.
      for (const [index, deliveryId] of [sent.id, null, null].entries()) {
        const row =
          deliveryId ??
          (
            await prisma.notificationDelivery.create({
              data: {
                eventKey: `digest.filler.${index}.${ctx.tag}`,
                channelType: "EMAIL_SMTP",
                audience: "USER",
                recipient: ctx.email,
                userId: ctx.userId,
              },
            })
          ).id;
        await prisma.notificationDigestItem.create({
          data: {
            windowId: window.id,
            deliveryId: row,
            eventKey: `digest.item.${index}.${ctx.tag}`,
            payload: {},
          },
        });
      }
      return '"waiting":3';
    },
  },
  NotificationTrackingEvent: {
    witnessedBy: "the tracking event `kind`",
    furnish: async (ctx) => {
      const sent = await delivery(ctx);
      const value = witness(ctx, "NotificationTrackingEvent");
      await prisma.notificationTrackingEvent.create({
        data: { deliveryId: sent.id, kind: value },
      });
      return value;
    },
  },

  /* --- what they wrote on the site ---------------------------------------- */

  UgcPost: {
    witnessedBy: "the post's `bodySource`",
    furnish: async (ctx) => (await ugcPost(ctx)).bodySource,
  },
  UgcReaction: {
    witnessedBy: "the reacted-to post's id",
    furnish: async (ctx) => {
      const post = await ugcPost(ctx);
      await prisma.ugcReaction.create({
        data: { userId: ctx.userId, postId: post.id, value: 1 },
      });
      return post.id;
    },
  },
  UgcReport: {
    witnessedBy: "the report `reason`",
    furnish: async (ctx) => {
      const post = await ugcPost(ctx);
      const value = witness(ctx, "UgcReport");
      await prisma.ugcReport.create({
        data: { postId: post.id, reporterId: ctx.userId, reason: value },
      });
      return value;
    },
  },

  /* --- enquiries and cases ------------------------------------------------ */

  FormSubmission: {
    witnessedBy: "a value the person typed into the form",
    furnish: async (ctx) => {
      await submission(ctx);
      return witness(ctx, "FormSubmission");
    },
  },
  FormSubmissionReply: {
    witnessedBy: "the reply `body`",
    furnish: async (ctx) => {
      const parent = await submission(ctx);
      const value = witness(ctx, "FormSubmissionReply");
      await prisma.formSubmissionReply.create({
        data: { submissionId: parent.id, body: value },
      });
      return value;
    },
  },
  Case: {
    witnessedBy: "the `trackingCode`",
    furnish: async (ctx) => (await supportCase(ctx)).trackingCode,
  },
  CaseEvent: {
    witnessedBy: "the event `type`",
    furnish: async (ctx) => {
      const parent = await supportCase(ctx);
      const value = witness(ctx, "CaseEvent");
      await prisma.caseEvent.create({ data: { caseId: parent.id, type: value } });
      return value;
    },
  },

  /* --- money -------------------------------------------------------------- */

  Wallet: {
    witnessedBy: "the wallet `title`",
    furnish: async (ctx) => (await wallet(ctx)).title,
  },
  WalletLedgerEntry: {
    witnessedBy: "the movement's `reason`",
    furnish: async (ctx) => {
      const w = await wallet(ctx);
      const row = await prisma.walletLedgerEntry.create({
        data: {
          walletId: w.id,
          direction: "CREDIT",
          amountMinor: 500,
          kind: "DEPOSIT",
          reason: witness(ctx, "WalletLedgerEntry"),
        },
      });
      return row.reason!;
    },
  },
  WalletDeposit: {
    witnessedBy:
      "the deposit's `startedAt`, a moment no other row has. NOT the `reason`: no page of\n      the person's shows it, so the copy withholds it on purpose (#312)",
    furnish: async (ctx) => {
      const w = await wallet(ctx);
      const row = await prisma.walletDeposit.create({
        data: {
          walletId: w.id,
          amountMinor: 500,
          currencyCode: "EUR",
          createdAt: new Date("2001-02-03T04:05:06.101Z"),
        },
      });
      return row.createdAt.toISOString();
    },
  },
  WalletHold: {
    witnessedBy:
      "the hold's `orderId`. NOT the `reason`: no page of the person's shows it, so the\n      copy withholds it on purpose (#312)",
    furnish: async (ctx) => {
      const w = await wallet(ctx);
      const row = await prisma.walletHold.create({
        data: { walletId: w.id, amountMinor: 100, orderId: witness(ctx, "WalletHold") },
      });
      return row.orderId!;
    },
  },

  /* --- the workspace, and what an operator left on the account ------------ */

  AdminNavPref: {
    witnessedBy: "a pinned navigation key",
    furnish: async (ctx) => {
      const value = witness(ctx, "AdminNavPref");
      await prisma.adminNavPref.create({ data: { adminId: ctx.userId, pinned: [value] } });
      return value;
    },
  },
  AuditLog: {
    witnessedBy:
      "the `action` itself, and it must be one the customer feed ALLOW-LISTS. The security " +
      "section is not a second read of the audit log: `CUSTOMER_VISIBLE_ACTIONS` names ten " +
      "actions and everything else is excluded by design, so a factory writing an arbitrary " +
      "action would report a policy as a missing row.",
    furnish: async (ctx) => {
      const value = "user.email_change";
      await prisma.auditLog.create({
        data: { actorId: ctx.userId, action: value, targetType: "user", targetId: ctx.userId },
      });
      return value;
    },
  },
  Remark: {
    witnessedBy: "the remark `body`",
    furnish: async (ctx) => {
      const value = witness(ctx, "Remark");
      await prisma.remark.create({
        data: {
          targetType: "user",
          targetId: ctx.userId,
          authorId: ctx.userId,
          body: value,
        },
      });
      return value;
    },
  },
  TimelineNode: {
    witnessedBy: "the node `type`",
    furnish: async (ctx) => {
      const value = witness(ctx, "TimelineNode");
      await prisma.timelineNode.create({
        data: {
          targetType: "user",
          targetId: ctx.userId,
          kind: "note",
          type: value,
          actorId: ctx.userId,
          actorKind: "ADMIN",
        },
      });
      return value;
    },
  },
  ChangeRecord: {
    witnessedBy:
      'the rendered fragment `"operation":"DELETE"`. The record itself carries no text the ' +
      "bundle emits — the batch id, the actor and the target are all withheld — and its " +
      "child fields are `ChangeField`'s witness, not its own. A deletion beside the update " +
      "below is the one thing about the record that is the record's.",
    furnish: async (ctx) => {
      await prisma.changeRecord.create({
        data: {
          batchId: `del-${ctx.tag}`,
          targetType: "user",
          targetId: ctx.userId,
          operation: "DELETE",
          actorId: ctx.userId,
          actorKind: "ADMIN",
        },
      });
      return '"operation":"DELETE"';
    },
  },
  ChangeField: {
    witnessedBy: "the changed `field` name",
    furnish: async (ctx) => {
      const value = witness(ctx, "ChangeField");
      const record = await prisma.changeRecord.create({
        data: {
          batchId: `b-${ctx.tag}`,
          targetType: "user",
          targetId: ctx.userId,
          actorId: ctx.userId,
          actorKind: "ADMIN",
        },
      });
      await prisma.changeField.create({
        data: { changeRecordId: record.id, field: value, oldValue: "a", newValue: "b" },
      });
      return value;
    },
  },

  /* --- the shop ----------------------------------------------------------- */

  CartCoupon: {
    witnessedBy: "the coupon `code`",
    furnish: async (ctx) => {
      const basket = await cart(ctx);
      const code = witness(ctx, "CartCoupon");
      const coupon = await makeCoupon({ data: { code, rules: [] } });
      await prisma.cartCoupon.create({ data: { cartId: basket.id, couponId: coupon.id } });
      return code;
    },
  },
  StockWaitlistEntry: {
    witnessedBy: "the waited-for unit's `code`",
    furnish: async (ctx) => {
      const unit = await productUnit(ctx);
      await prisma.stockWaitlistEntry.create({
        data: {
          productUnitId: unit.id,
          email: ctx.email,
          userId: ctx.userId,
          unsubscribeToken: `wl-${ctx.tag}`,
        },
      });
      return unit.code!;
    },
  },
  SlotBooking: {
    witnessedBy: "the booked `slotDate`",
    furnish: async (ctx) => {
      const parent = await order(ctx);
      // The DATE, not the slot's label: the order renders `slot: { date }` and
      // nothing else about the booking, so a label would have been a witness
      // for a value this bundle never emits.
      const value = "2027-03-19";
      const method = await prisma.shippingMethod.create({
        data: { key: `m-${ctx.tag}`, title: `Method ${ctx.tag}`, requiresSlot: true },
      });
      const slot = await prisma.shippingSlot.create({
        data: {
          methodId: method.id,
          label: `Slot ${ctx.tag}`,
          startTime: "09:00",
          endTime: "12:00",
          capacity: 5,
        },
      });
      await prisma.slotBooking.create({
        data: { slotId: slot.id, slotDate: value, orderId: parent.id },
      });
      return value;
    },
  },
  OnboardingProgress: {
    witnessedBy: "the completed step's key",
    furnish: async (ctx) => {
      // The step KEY is the witness because it is what the bundle renders — the
      // entry id is deliberately absent, being per-locale and re-minted when a
      // tour is re-authored (M62b T62.7).
      const value = witness(ctx, "OnboardingProgress");
      await prisma.onboardingProgress.create({ data: { userId: ctx.userId, stepKey: value } });
      return value;
    },
  },
  DownloadGrant: {
    witnessedBy: "the granted `fieldKey`",
    furnish: async (ctx) => {
      const target = await entry(ctx);
      const value = witness(ctx, "DownloadGrant");
      await prisma.downloadGrant.create({
        data: {
          entryId: target.id,
          fieldKey: value,
          itemIndex: 0,
          email: ctx.email,
          tokenHash: `dl-${ctx.tag}`,
          expiresAt: new Date(Date.now() + 86_400_000),
        },
      });
      return value;
    },
  },
  EntryVisit: {
    witnessedBy: "the id of the entry that was read",
    furnish: async (ctx) => {
      const target = await entry(ctx);
      // The entry id, because the visit is exported as WHAT was read and when.
      // Its dedupe key is `u:<their own id>` and the window start is how the
      // count is taken — neither tells the person anything about themselves,
      // and both are withheld on purpose.
      const value = target.id;
      await prisma.entryVisit.create({
        data: {
          entryId: target.id,
          locale: "en",
          dedupeKey: `dk-${ctx.tag}`,
          userId: ctx.userId,
          windowStart: new Date(),
        },
      });
      return value;
    },
  },

  /* --- the invoice, and the claim raised against it ----------------------- */

  LegalDocument: {
    witnessedBy: "the `documentNumber`",
    furnish: async (ctx) => (await legalDocument(ctx)).documentNumber,
  },
  LegalDocumentLine: {
    witnessedBy: "the line `title`",
    furnish: async (ctx) => {
      const document = await legalDocument(ctx);
      const value = witness(ctx, "LegalDocumentLine");
      await prisma.legalDocumentLine.create({
        data: {
          documentId: document.id,
          sortOrder: 0,
          title: value,
          quantity: 1,
          unit: "piece",
          unitPriceMinor: 1000,
          netMinor: 1000,
          taxMinor: 220,
          grossMinor: 1220,
          kind: "GOODS",
        },
      });
      return value;
    },
  },
  Claim: {
    witnessedBy: "the `claimNumber`",
    furnish: async (ctx) => (await claim(ctx)).claimNumber,
  },
  ClaimItem: {
    witnessedBy: "the claimed reason the customer typed",
    furnish: async (ctx) => {
      const [raised, line] = [await claim(ctx), await orderLine(ctx)];
      const value = witness(ctx, "ClaimItem");
      await prisma.claimItem.create({
        data: {
          claimId: raised.id,
          orderLineId: line.id,
          requestedQty: 1,
          claimedReason: value,
        },
      });
      return value;
    },
  },
  PendingErasure: {
    witnessedBy: "the withheld document's number",
    furnish: async (ctx) => {
      const value = witness(ctx, "PendingErasure");
      await prisma.pendingErasure.create({
        data: {
          userId: ctx.userId,
          subjectEmail: ctx.email,
          documentNumber: value,
          executableAt: new Date(Date.now() + 86_400_000),
        },
      });
      return value;
    },
  },
  PaymentTransaction: {
    witnessedBy: "the transaction's `trackingCode`",
    furnish: async (ctx) => {
      const value = witness(ctx, "PaymentTransaction");
      await prisma.paymentTransaction.create({
        data: {
          providerKey: "manual",
          amountMinor: 1220,
          currencyCode: "EUR",
          userId: ctx.userId,
          trackingCode: value,
        },
      });
      return value;
    },
  },

  /* --- membership --------------------------------------------------------- */

  Subscription: {
    witnessedBy: "the `grantReason`",
    furnish: async (ctx) => (await subscription(ctx)).grantReason!,
  },
  MembershipUsage: {
    witnessedBy:
      "the use's `at`, a moment no other row has. NOT the `reason`: whoever recorded the\n      use wrote it and no page of the person's shows it, so the copy withholds it (#312)",
    furnish: async (ctx) => {
      const plan = await subscription(ctx);
      const row = await prisma.membershipUsage.create({
        data: {
          subscriptionId: plan.id,
          amount: -1,
          kind: "CONSUME",
          reason: witness(ctx, "MembershipUsage"),
          occurredAt: new Date("2001-02-03T04:05:06.202Z"),
        },
      });
      return row.occurredAt.toISOString();
    },
  },
  SubscriptionChargeAttempt: {
    witnessedBy: "the `declineReason` the gateway gave",
    furnish: async (ctx) => {
      const plan = await subscription(ctx);
      const value = witness(ctx, "SubscriptionChargeAttempt");
      await prisma.subscriptionChargeAttempt.create({
        data: {
          subscriptionId: plan.id,
          periodKey: "2026-09",
          attemptNumber: 1,
          amountMinor: 1000,
          currencyCode: "EUR",
          idempotencyKey: `chg-${ctx.tag}`,
          declineReason: value,
        },
      });
      return value;
    },
  },

  SubscriptionCycle: {
    witnessedBy: "the invoice line's `description` the cycle was priced with",
    furnish: async (ctx) => {
      const plan = await subscription(ctx);
      const value = witness(ctx, "SubscriptionCycle");
      await prisma.subscriptionCycle.create({
        data: {
          subscriptionId: plan.id,
          cycleNumber: 1,
          periodKey: "2026-09-01",
          periodStart: new Date("2026-09-01T00:00:00Z"),
          periodEnd: new Date("2026-10-01T00:00:00Z"),
          netMinor: 1000,
          taxMinor: 0,
          grossMinor: 1000,
          currencyCode: "EUR",
          invoiceBasis: { lineTitle: value },
        },
      });
      return value;
    },
  },

  TermsAcceptance: {
    // The device id: a free string on the row that the export renders verbatim.
    witnessedBy: "the `deviceId` the acceptance was recorded with",
    furnish: async (ctx) => {
      const value = witness(ctx, "TermsAcceptance");
      const document = await prisma.termsDocument.create({
        data: { key: `terms-${ctx.tag}`.toLowerCase(), title: "Terms" },
      });
      const version = await prisma.termsDocumentVersion.create({
        data: {
          documentId: document.id,
          version: 1,
          bodies: { en: "The terms." },
          effectiveAt: new Date(),
          publishedAt: new Date(),
        },
      });
      await prisma.termsAcceptance.create({
        data: {
          userId: ctx.userId,
          documentId: document.id,
          versionId: version.id,
          deviceId: value,
        },
      });
      return value;
    },
  },
  SupportVisitRead: {
    // The route carries the witness: it is a free string on the row, and it is
    // the one field of the four the export renders verbatim. The MODEL is a
    // Prisma model name and the record id is deliberately not exported, so
    // neither could witness anything.
    witnessedBy: "the `route` the read happened on",
    furnish: async (ctx) => {
      const value = witness(ctx, "SupportVisitRead");
      await prisma.supportVisitRead.create({
        data: {
          visitId: `visit-${ctx.tag}`,
          subjectUserId: ctx.userId,
          model: "Order",
          recordId: `ord-${ctx.tag}`,
          route: value,
        },
      });
      return value;
    },
  },

  MembershipTrial: {
    // A trial row is four foreign keys and a date — it has no free text of its
    // own to carry a witness. So the witness is the PLAN it was taken on, on
    // its own plan rather than the shared one: the section renders that name,
    // and a trial rendered under the wrong plan is a defect this would catch.
    witnessedBy: "the name of the plan the trial was taken on",
    furnish: async (ctx) => {
      const value = witness(ctx, "MembershipTrial");
      const sibling = await membershipPlan(ctx);
      const plan = await prisma.membershipPlan.create({
        data: {
          key: `trial-plan-${ctx.tag}`,
          name: value,
          categoryId: sibling.categoryId,
          volumeType: "QUOTA",
          quotaAmount: 10,
          quotaUnit: "download",
          trialOffered: true,
        },
      });
      await prisma.membershipTrial.create({ data: { userId: ctx.userId, planId: plan.id } });
      return value;
    },
  },

  /* --- who they are to the organisation ----------------------------------- */

  Membership: {
    witnessedBy:
      "the name of the organisation joined — a SECOND one, because the account\n      is already a member of the root and that membership carries no value of its own",
    furnish: async (ctx) => {
      const value = witness(ctx, "Membership");
      const org = await prisma.organization.create({
        data: { key: `org-${ctx.tag}`.toLowerCase(), name: value },
      });
      await prisma.membership.create({ data: { userId: ctx.userId, organizationId: org.id } });
      return value;
    },
  },
  RoleAssignment: {
    witnessedBy: "the assigned role's `name`",
    furnish: async (ctx) => {
      const assigned = await role(ctx);
      await prisma.roleAssignment.create({
        data: { userId: ctx.userId, roleId: assigned.id },
      });
      return assigned.name;
    },
  },
  LabelOperator: {
    witnessedBy: "the label `name`",
    furnish: async (ctx) => {
      const value = witness(ctx, "LabelOperator");
      const label = await prisma.label.create({
        data: { key: `l-${ctx.tag}`.toLowerCase(), name: value },
      });
      await prisma.labelOperator.create({ data: { labelId: label.id, userId: ctx.userId } });
      return value;
    },
  },
  // #182: a conversation they opened, and the public message in it.
  HelpdeskConversation: {
    witnessedBy: "the requester's name on the conversation, in `support`",
    furnish: async (ctx) => {
      const org = await organization(ctx);
      const value = witness(ctx, "HelpdeskConversation");
      await prisma.helpdeskConversation.create({
        data: {
          organizationId: org.id,
          channel: "form",
          requesterUserId: ctx.userId,
          requesterName: value,
        },
      });
      return value;
    },
  },
  HelpdeskMessage: {
    witnessedBy: "the body of a public message they wrote, in `support`",
    furnish: async (ctx) => {
      const org = await organization(ctx);
      const value = witness(ctx, "HelpdeskMessage");
      const conversation = await prisma.helpdeskConversation.create({
        data: { organizationId: org.id, channel: "form", requesterUserId: ctx.userId },
      });
      await prisma.helpdeskMessage.create({
        data: {
          conversationId: conversation.id,
          seq: 1,
          publicSeq: 1,
          visibility: "PUBLIC",
          authorType: "REQUESTER",
          authorUserId: ctx.userId,
          body: value,
          channel: "form",
        },
      });
      return value;
    },
  },
  HelpdeskTicket: {
    witnessedBy: "the `subject` of a ticket on a conversation they opened, in `support`",
    furnish: async (ctx) => {
      const org = await organization(ctx);
      const value = witness(ctx, "HelpdeskTicket");
      const conversation = await prisma.helpdeskConversation.create({
        data: { organizationId: org.id, channel: "form", requesterUserId: ctx.userId },
      });
      await prisma.helpdeskTicket.create({
        data: {
          conversationId: conversation.id,
          organizationId: org.id,
          number: 1,
          subject: value,
        },
      });
      return value;
    },
  },
  // #183: a live chat on a conversation they opened, a widget visitor linked to
  // their account, and their live-chat profile as an operator.
  HelpdeskChatSession: {
    witnessedBy: "the page the chat started on, in the conversation's `chats`, in `support`",
    furnish: async (ctx) => {
      const org = await organization(ctx);
      const value = `https://shop.example/${witness(ctx, "HelpdeskChatSession")}`;
      const conversation = await prisma.helpdeskConversation.create({
        data: { organizationId: org.id, channel: "widget", requesterUserId: ctx.userId },
      });
      await prisma.helpdeskChatSession.create({
        data: {
          organizationId: org.id,
          conversationId: conversation.id,
          firstSeq: 1,
          pageUrl: value,
        },
      });
      return value;
    },
  },
  HelpdeskVisitor: {
    witnessedBy: "the visitor's `name`, in `supportVisitors`",
    furnish: async (ctx) => {
      const org = await organization(ctx);
      const value = witness(ctx, "HelpdeskVisitor");
      await prisma.helpdeskVisitor.create({
        data: {
          organizationId: org.id,
          tokenHash: `token-${ctx.tag}`,
          userId: ctx.userId,
          name: value,
        },
      });
      return value;
    },
  },
  HelpdeskAgentProfile: {
    witnessedBy: "the `displayName` visitors see them as, in `supportAgentProfiles`",
    furnish: async (ctx) => {
      const org = await organization(ctx);
      const value = witness(ctx, "HelpdeskAgentProfile");
      await prisma.helpdeskAgentProfile.create({
        data: { organizationId: org.id, userId: ctx.userId, displayName: value },
      });
      return value;
    },
  },
  DepartmentMember: {
    witnessedBy: "the team's `name`, beside the membership it stands on (#181)",
    furnish: async (ctx) => {
      const org = await organization(ctx);
      const value = witness(ctx, "DepartmentMember");
      const team = await prisma.department.create({
        data: {
          organizationId: org.id,
          key: `team_${ctx.tag}`
            .toLowerCase()
            .replace(/[^a-z0-9_]/g, "_")
            .slice(0, 64),
          name: { en: value },
        },
      });
      await prisma.departmentMember.create({ data: { departmentId: team.id, userId: ctx.userId } });
      return value;
    },
  },
  PersonIntroduction: {
    witnessedBy: "the address the operator typed, which is NOT the account's own",
    furnish: async (ctx) => {
      const org = await organization(ctx);
      const value = `${witness(ctx, "PersonIntroduction").toLowerCase()}@example.test`;
      await prisma.personIntroduction.create({
        data: { userId: ctx.userId, organizationId: org.id, email: value, introducedById: "op" },
      });
      return value;
    },
  },
  OrganizationInvitation: {
    witnessedBy: "the invited address, which is NOT the account's own",
    furnish: async (ctx) => {
      const org = await organization(ctx);
      const value = `${witness(ctx, "OrganizationInvitation").toLowerCase()}@example.test`;
      await prisma.organizationInvitation.create({
        data: {
          organizationId: org.id,
          email: value,
          tokenHash: `inv-${ctx.tag}`,
          expiresAt: new Date(Date.now() + 86_400_000),
          acceptedByUserId: ctx.userId,
        },
      });
      return value;
    },
  },
  UserCustomerGroup: {
    witnessedBy: "the group `name`",
    furnish: async (ctx) => {
      const value = witness(ctx, "UserCustomerGroup");
      const group = await prisma.customerGroup.create({
        data: { key: `g-${ctx.tag}`.toLowerCase(), name: value },
      });
      await prisma.userCustomerGroup.create({ data: { userId: ctx.userId, groupId: group.id } });
      return value;
    },
  },

  /* --- the file they uploaded --------------------------------------------- */

  CaseDocument: {
    witnessedBy:
      "the `reviewerNote` left on it. The file itself is exported BY REFERENCE — a\n      download path, never the bytes or the stored name",
    furnish: async (ctx) => {
      const [file, matter] = [await asset(ctx), await supportCase(ctx)];
      await prisma.caseDocument.create({
        data: {
          userId: ctx.userId,
          caseId: matter.id,
          type: "identity",
          assetId: file.id,
          reviewerNote: witness(ctx, "CaseDocument"),
        },
      });
      return witness(ctx, "CaseDocument");
    },
  },

  /* --- M60: the capability a person was issued ---------------------------- */

  UploadGrant: {
    // 🔒 The witness is the DECLARED MIME TYPE, and the choice is forced rather
    // than convenient. This section deliberately carries no free text: it
    // withholds `storageKey` (a key reaches the bytes) and `originalName`, so
    // the only fields a factory can plant a recognisable value in are the
    // declared type, the declared size and the timestamps. A vendor MIME type
    // is a real value of a real field — a caller genuinely declares it — which
    // a made-up filename in a withheld column would not be.
    witnessedBy:
      "the `declaredMimeType`, which the uploads section renders verbatim. The section " +
      "carries no free text on purpose — `storageKey` and `originalName` are withheld — " +
      "so this is the only field a witness can honestly live in",
    furnish: async (ctx) => {
      const value = `application/vnd.export-witness.${ctx.tag}`;
      const policy = await prisma.uploadPolicy.findFirstOrThrow({ where: { key: "default" } });
      await prisma.uploadGrant.create({
        data: {
          organizationId: "org_root",
          uploadPolicyId: policy.id,
          requestedById: ctx.userId,
          storageKey: `uploads/staging/default/${ctx.tag}-witness.bin`,
          originalName: "declaration.bin",
          declaredMimeType: value,
          declaredSizeBytes: 4096,
          expiresAt: new Date(Date.now() + 900_000),
        },
      });
      return value;
    },
  },
  CollectionItem: {
    witnessedBy: "the title of the rail they were placed on",
    furnish: async (ctx) => {
      const value = witness(ctx, "CollectionItem");
      // The TITLE, not the key: `key` is slug-shaped and the witness carries
      // capitals and dashes. The title is what the section renders anyway, so
      // the assertion is about the field a person actually reads.
      const rail = await prisma.collection.create({
        data: { key: `rail-${ctx.tag.toLowerCase()}`, title: value },
      });
      await prisma.collectionItem.create({
        data: { collectionId: rail.id, position: 0, userId: ctx.userId },
      });
      return value;
    },
  },
};

/**
 * Models the bundle maps and this registry does not furnish yet, with why.
 *
 * 🔒 Every entry is a statement that the model's rendering is **unproved**, not
 * that it is fine. The guard reports the count in its own output, so the size of
 * this table is visible from a passing run rather than only from reading it.
 */
export const OWED: Record<string, string> = {};

/** Models named in `FURNISHES` or `OWED` that the bundle does not map at all. */
export function ghostModels(): string[] {
  return [...Object.keys(FURNISHES), ...Object.keys(OWED)].filter((m) => !(m in sectionOf()));
}

/** A tag unique to one furnishing run. */
export const newTag = () => randomUUID().slice(0, 8).toUpperCase();
