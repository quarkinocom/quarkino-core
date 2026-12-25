import type { PrismaClient } from "../../src/generated/prisma/client.js";
import { ensureImplicitUnit } from "../../src/repositories/catalog/product-unit.repository.js";
import { PRODUCT_TYPE_KEY } from "../../src/services/catalog/product-type-key.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";

/**
 * The records that turn a generated database into a SHOP somebody can look at
 * (M62b T62.6 AC1).
 *
 * ## Why these and not others
 *
 * The list is not a taste. It is what `test/integration/demo-instance.test.ts`
 * found empty when it walked the generated endpoint inventory, minus the
 * surfaces that a healthy demo SHOULD leave empty — a record of operator
 * actions nobody took, a queue of faults nobody caused, a ledger of money that
 * never moved. Those are named in that file with their reasons; these are the
 * ones a demo is worse without.
 *
 * Everything here is idempotent by key, and every address is on an RFC-reserved
 * domain (AC4).
 */

const DEMO_EMAIL_DOMAIN = "demo.test";

export async function seedDemoContent(prisma: PrismaClient): Promise<void> {
  await seedMerchandising(prisma);
  await seedMemberships(prisma);
  await seedAudience(prisma);
  await seedOperations(prisma);
  await seedCuration(prisma);
  await seedFieldShapes(prisma);
  await seedStock(prisma);
  await seedMediaFolders(prisma);
  await seedTeams(prisma);
  await seedChatWidget(prisma);
}

/**
 * The teams a desk routes work to (#181), as a shop starts with them. No one is
 * put on them: who answers the customers is the operator's first decision, not
 * the demo's.
 */
async function seedTeams(prisma: PrismaClient): Promise<void> {
  const teams = [
    { key: "sales", name: { en: "Sales", fa: "فروش" } },
    { key: "support", name: { en: "Customer support", fa: "پشتیبانی مشتریان" } },
  ];
  for (const [index, team] of teams.entries()) {
    await prisma.department.upsert({
      where: { organizationId_key: { organizationId: ROOT_ORGANIZATION_ID, key: team.key } },
      update: {},
      create: { ...team, organizationId: ROOT_ORGANIZATION_ID, sortOrder: index },
    });
  }
}

/**
 * One chat widget (#183), as a shop sets its first one up: on the shop's own
 * site, offering the two teams above, with a short pre-chat form. Seeded for
 * an instance that runs the `helpdesk` module on the demo's data (the panel's
 * design work does); the demo app itself runs no desk, so it lists nothing.
 * The key is fixed, so a second run finds it; like every widget key, it
 * grants nothing. The site is on a reserved domain (AC4). No ban is
 * seeded: a ban answers a real visitor's misconduct, and a demo that showed
 * one would teach an operator to ban by default.
 */
async function seedChatWidget(prisma: PrismaClient): Promise<void> {
  const teams = await prisma.department.findMany({
    where: { organizationId: ROOT_ORGANIZATION_ID, key: { in: ["sales", "support"] } },
    orderBy: { sortOrder: "asc" },
    select: { id: true },
  });
  const config = {
    appearance: { primaryColor: "#2563EB", position: "bottom-right", launcherIcon: "chat" },
    texts: {
      en: {
        title: "Chat with us",
        greeting: "Hello! Ask us anything about an order or a product.",
        offlineGreeting: "Nobody is online right now. Leave a message and we will email you.",
      },
      fa: {
        title: "گفتگو با ما",
        greeting: "سلام! هر پرسشی دربارهٔ سفارش یا محصول دارید بپرسید.",
        offlineGreeting: "اکنون کسی آنلاین نیست. پیام بگذارید تا با ایمیل پاسخ دهیم.",
      },
    },
    preChat: {
      enabled: true,
      fields: [
        { key: "name", type: "text", required: true, label: { en: "Your name", fa: "نام شما" } },
        {
          key: "email",
          type: "email",
          required: "offline_only",
          label: { en: "Email", fa: "ایمیل" },
        },
        { key: "team", type: "department", label: { en: "Topic", fa: "موضوع" } },
      ],
    },
    features: { attachments: true, rating: true, transcript: true, showQueuePosition: true },
  };
  await prisma.helpdeskWidget.upsert({
    where: { key: "hw_demo-shop-site-widget-01" },
    update: {},
    create: {
      key: "hw_demo-shop-site-widget-01",
      organizationId: ROOT_ORGANIZATION_ID,
      name: "Shop site",
      departmentIds: teams.map((team) => team.id),
      allowedOrigins: ["https://shop.example", "https://www.shop.example"],
      identityMode: "anonymous",
      offlineMode: "ticket",
      config,
    },
  });
}

/** One unit for each product the recipes brought, as a cart would mint it. */
async function seedStock(prisma: PrismaClient): Promise<void> {
  const products = await prisma.entry.findMany({
    where: { contentType: { key: PRODUCT_TYPE_KEY }, deletedAt: null },
    distinct: ["translationGroupId"],
    orderBy: { id: "asc" },
    select: { id: true },
  });
  for (const product of products) {
    await prisma.$transaction((tx) => ensureImplicitUnit(product.id, tx));
  }
}

/** The library's placeholder images, filed the way an operator would file them. */
async function seedMediaFolders(prisma: PrismaClient): Promise<void> {
  const folders = [
    { folder: "brand", checksums: ["seed-logo", "seed-hero"] },
    { folder: "products", checksums: ["seed-product"] },
  ];
  for (const { folder, checksums } of folders) {
    await prisma.asset.updateMany({
      where: { checksum: { in: checksums }, folder: null },
      data: { folder },
    });
  }
}

/**
 * Two named field sets — the shapes an instance stops retyping (M58 T58.4).
 *
 * Seeded rather than named in `EXPECTED_EMPTY`, because this is the one class
 * of record on that list a demo genuinely SHOULD invent: a field set is not
 * something that happened, it is something an operator declared, and the whole
 * argument for the feature is that the second content type reuses the first
 * one's address instead of typing it again. A demo that leaves the picker empty
 * demonstrates the retyping.
 *
 * They are declared and deliberately NOT applied to a definition. Applying one
 * copies its members into the owner's item slot, and a demo that shipped an
 * applied set would make the copy look like the source — the thing T58.4's
 * update path exists to keep straight.
 */
async function seedFieldShapes(prisma: PrismaClient): Promise<void> {
  const sets = [
    {
      key: "address",
      name: "Address",
      description: "Street, city, postcode and country — the shape every form asks for.",
      members: [
        { key: "line1", label: "Address line 1", type: "TEXT", required: true },
        { key: "line2", label: "Address line 2", type: "TEXT" },
        { key: "city", label: "City", type: "TEXT", required: true },
        { key: "postcode", label: "Postcode", type: "TEXT", required: true },
        { key: "country", label: "Country", type: "TEXT", required: true },
      ],
    },
    {
      key: "contact",
      name: "Contact",
      description: "A name and two ways to reach it.",
      members: [
        { key: "name", label: "Name", type: "TEXT", required: true },
        { key: "email", label: "Email", type: "TEXT" },
        { key: "phone", label: "Phone", type: "TEXT" },
      ],
    },
  ];
  for (const set of sets) {
    await prisma.fieldSet.upsert({
      where: { key: set.key },
      update: {},
      create: { ...set, members: set.members },
    });
  }
}

/** Coupons, campaigns and a price list — the levers a shop actually pulls. */
async function seedMerchandising(prisma: PrismaClient): Promise<void> {
  const rulebook = await prisma.couponRulebook.upsert({
    where: { id: "demo-rulebook" },
    update: {},
    create: {
      id: "demo-rulebook",
      name: "Seasonal offers",
      draftRules: [{ type: "percent_off", config: { percent: 10 } }],
    },
  });
  await prisma.coupon.upsert({
    where: { code: "DEMO10" },
    update: {},
    create: {
      code: "DEMO10",
      description: "10% off, for looking around",
      rulebookId: rulebook.id,
      rules: [{ type: "percent_off", config: { percent: 10 } }],
    },
  });

  await prisma.campaign.upsert({
    where: { key: "demo-winter" },
    update: {},
    create: {
      key: "demo-winter",
      name: "Winter selection",
      discountKind: "PERCENT",
      value: 15,
      badgeLabel: "Winter",
      // Bounded on both sides: a campaign with no end is the one that is still
      // discounting in June, and a demo should model the habit it wants.
      startsAt: new Date("2026-01-01T00:00:00.000Z"),
      endsAt: new Date("2026-03-01T00:00:00.000Z"),
    },
  });

  const currency = await prisma.currency.findFirst({ where: { isDefault: true } });
  if (currency) {
    await prisma.priceList.upsert({
      where: { key: "demo-trade" },
      update: {},
      create: {
        key: "demo-trade",
        name: "Trade prices",
        currencyCode: currency.code,
        priority: 10,
      },
    });
    // Two wrappings a basket can choose, priced in the shop's own currency.
    for (const [position, key, name, amountMinor] of [
      [0, "demo-box", "Gift box", 450],
      [1, "demo-ribbon", "Ribbon and card", 200],
    ] as const) {
      await prisma.giftPackagingOption.upsert({
        where: { organizationId_key: { organizationId: ROOT_ORGANIZATION_ID, key } },
        update: {},
        create: {
          key,
          name,
          position,
          prices: { create: [{ currencyCode: currency.code, amountMinor }] },
        },
      });
    }
  }
}

/** One category, one plan of each shape a membership can take, and one held. */
async function seedMemberships(prisma: PrismaClient): Promise<void> {
  const existing = await prisma.membershipPlanCategory.findFirst({ where: { key: "demo-club" } });
  const category =
    existing ??
    (await prisma.membershipPlanCategory.create({
      data: { key: "demo-club", name: "Club", description: "The demo's membership tiers." },
    }));

  const plans = [
    {
      key: "demo-club-annual",
      name: "Annual",
      volumeType: "TIME" as const,
      termUnit: "YEAR" as const,
      termCount: 1,
      quotaAmount: null,
      quotaUnit: null,
    },
    {
      key: "demo-club-credits",
      name: "Ten visits",
      volumeType: "QUOTA" as const,
      termUnit: null,
      termCount: null,
      quotaAmount: 10,
      quotaUnit: "visit",
    },
  ];
  for (const plan of plans) {
    if (await prisma.membershipPlan.findFirst({ where: { key: plan.key } })) continue;
    await prisma.membershipPlan.create({
      data: { ...plan, categoryId: category.id, entitlements: ["album.download"], graceDays: 14 },
    });
  }

  // One membership, given rather than bought: it claims no payment and no
  // order, and the list shows what a held plan looks like.
  const plan = await prisma.membershipPlan.findFirst({ where: { key: "demo-club-annual" } });
  const member = await prisma.user.findFirst({
    where: { role: "CUSTOMER" },
    orderBy: { email: "asc" },
    select: { id: true },
  });
  if (plan && member) {
    const startsAt = new Date();
    const endsAt = new Date(startsAt);
    endsAt.setUTCFullYear(endsAt.getUTCFullYear() + 1);
    await prisma.subscription.upsert({
      where: { id: "demo-membership" },
      update: {},
      create: {
        id: "demo-membership",
        userId: member.id,
        planId: plan.id,
        planCategoryId: category.id,
        status: "ACTIVE",
        source: "GRANTED",
        grantReason: "The demo's example of a membership given at the desk.",
        startsAt,
        endsAt,
      },
    });
  }
}

/** Subscribers, the profile fields a shop asks its customers for, and a public profile. */
async function seedAudience(prisma: PrismaClient): Promise<void> {
  const subscribers = [
    { local: "ada", status: "SUBSCRIBED" as const },
    { local: "grace", status: "SUBSCRIBED" as const },
    // One of each state, so the list shows what the states LOOK like — a
    // subscriber list where every row is identical teaches an operator nothing.
    { local: "alan", status: "PENDING" as const },
    { local: "edsger", status: "UNSUBSCRIBED" as const },
  ];
  for (const [index, subscriber] of subscribers.entries()) {
    const email = `${subscriber.local}@${DEMO_EMAIL_DOMAIN}`;
    if (await prisma.newsletterSubscriber.findUnique({ where: { email } })) continue;
    await prisma.newsletterSubscriber.create({
      data: {
        email,
        consentStatus: subscriber.status,
        confirmedAt: subscriber.status === "SUBSCRIBED" ? new Date() : null,
        unsubscribedAt: subscriber.status === "UNSUBSCRIBED" ? new Date() : null,
        unsubscribeToken: `demo-unsub-${index}`,
      },
    });
  }

  const fields = [
    { key: "demo_company", type: "TEXT", label: "Company", groupKey: "business" },
    { key: "demo_vat_id", type: "TEXT", label: "VAT number", groupKey: "business" },
    { key: "demo_how_heard", type: "SELECT", label: "How did you hear about us?", groupKey: null },
  ];
  for (const [index, field] of fields.entries()) {
    await prisma.profileFieldDefinition.upsert({
      where: { key: field.key },
      update: {},
      create: {
        key: field.key,
        type: field.type,
        label: field.label,
        groupKey: field.groupKey,
        sortOrder: index,
        surfaces: ["profile"],
        ...(field.type === "SELECT"
          ? {
              config: {
                options: [
                  { value: "search", label: "Search" },
                  { value: "friend", label: "A friend" },
                ],
              },
            }
          : {}),
      },
    });
  }

  // A public profile waiting for moderation, for the showcase's reviewer: the
  // showcase recipe stays neutral about who its authors are, and the queue a
  // demo shows should not be empty (M71 T71.10).
  const reviewer = await prisma.user.findUnique({
    where: { email: "ugc-reviewer@example.test" },
    select: { id: true },
  });
  if (reviewer) {
    await prisma.publicProfile.upsert({
      where: { userId: reviewer.id },
      update: {},
      create: {
        userId: reviewer.id,
        handle: "ada",
        displayName: "Ada R.",
        bio: "Reviews what she buys, briefly.",
        isPublic: true,
      },
    });
  }
}

/** The desk's own furniture: labels, links, a glossary, an enquiry to answer. */
async function seedOperations(prisma: PrismaClient): Promise<void> {
  const labels = [
    { key: "demo-vip", name: "VIP", colour: "#b8860b" },
    { key: "demo-follow-up", name: "Follow up", colour: "#2f6f4f" },
  ];
  for (const [index, label] of labels.entries()) {
    await prisma.label.upsert({
      where: { key: label.key },
      update: {},
      create: { ...label, sortOrder: index, applicableOwnerTypes: ["order", "user"] },
    });
  }

  await prisma.redirect.upsert({
    where: { sourcePath: "/old-collection" },
    update: {},
    create: {
      sourcePath: "/old-collection",
      target: "/catalog",
      note: "The demo's example of a tidied-up URL.",
    },
  });

  await prisma.shortLink.upsert({
    where: { key: "demo" },
    update: {},
    create: {
      key: "demo",
      targetUrl: "https://example.com/demo",
      isManual: true,
      note: "Demo link",
    },
  });

  const glossary = [
    { term: "atelier", targets: { fa: "کارگاه" } },
    { term: "provenance", targets: { fa: "خاستگاه" } },
  ];
  for (const entry of glossary) {
    if (await prisma.glossaryTerm.findFirst({ where: { term: entry.term } })) continue;
    await prisma.glossaryTerm.create({ data: entry });
  }

  // An enquiry in the inbox, against whichever form the install published.
  const form = await prisma.form.findFirst({ where: { status: "PUBLISHED" } });
  if (form && (await prisma.formSubmission.count()) === 0) {
    await prisma.formSubmission.create({
      data: {
        formId: form.id,
        contactName: "Ada Lovelace",
        contactEmail: `ada@${DEMO_EMAIL_DOMAIN}`,
        valuesJson: { message: "Is the demo piece still available?" },
      },
    });
  }
}

/**
 * One curated rail, arranged by hand (M52 T52.2).
 *
 * A collection is not a record of anything that happened — it is an editorial
 * DECISION, the same kind of thing as a coupon or a price list — so unlike the
 * surfaces named in `EXPECTED_EMPTY`, a demo can fill this one honestly. A
 * homepage rail is also the feature's whole point: what the editor chose, in
 * the order they chose it, rather than "newest four" evaluated at render time.
 *
 * It places whatever the generator already published rather than authoring
 * entries of its own. A rail pointing at content the rest of the demo does not
 * have would show an editor an arrangement of nothing.
 */
async function seedCuration(prisma: PrismaClient): Promise<void> {
  const rail = await prisma.collection.upsert({
    where: { organizationId_key: { organizationId: "org_root", key: "demo-homepage-rail" } },
    update: {},
    create: {
      key: "demo-homepage-rail",
      title: "Homepage rail",
      purpose: "What we are putting in front of visitors this week.",
    },
  });

  const featured = await prisma.entry.findMany({
    where: { status: "PUBLISHED" },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    select: { id: true },
    take: 4,
  });

  for (const [position, entry] of featured.entries()) {
    await prisma.collectionItem.upsert({
      where: { collectionId_entryId: { collectionId: rail.id, entryId: entry.id } },
      update: {},
      create: { collectionId: rail.id, entryId: entry.id, position },
    });
  }
}
