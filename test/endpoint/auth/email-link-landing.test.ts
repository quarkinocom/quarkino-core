import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => queues);
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => notifyMock);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { hashOpaqueToken } = await import("../../../src/utils/crypto.js");
const { STOREFRONT_URL_KEY } = await import("../../../src/services/settings/storefront-url.js");

/**
 * `GET /auth/verify-email/{token}`: where the browser goes (#214).
 *
 *   EL1. 🔴 an operator lands on the panel, for a changed and for a verified
 *        address, and for a link that ran out.
 *   EL2. 🔴 a customer lands on their organisation's storefront; one in none, or
 *        in several, on the instance's.
 *   EL3. a token nobody holds lands on the instance's storefront.
 *   EL4. 🔒 nothing in the request chooses: not a query, a Host, a Referer or a
 *        forwarded host.
 *   EL5. without ADMIN_APP_URL an operator lands where a customer does, never on
 *        this API, which has no page.
 */

const PANEL = "https://panel.example.test";
const SHOP = "http://localhost:3000";
let app: FastifyInstance;

beforeAll(async () => {
  process.env.ADMIN_APP_URL = `${PANEL}/`;
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  await app.close();
  delete process.env.ADMIN_APP_URL;
});
beforeEach(resetDatabase);

let n = 0;
const hour = 60 * 60 * 1000;

/** An account with a change of address waiting for its link to be followed. */
async function changing(role: "ADMIN" | "CUSTOMER", expiresIn = hour) {
  const token = `change-token-${(n += 1)}`;
  const user = await prisma.user.create({
    data: {
      email: `old${n}@example.test`,
      role,
      pendingEmail: `new${n}@example.test`,
      pendingEmailTokenHash: hashOpaqueToken(token),
      pendingEmailExpiresAt: new Date(Date.now() + expiresIn),
    },
  });
  return { token, user };
}

async function shopOf(userId: string, storefront: string) {
  const key = `shop-${(n += 1)}`;
  const organization = await prisma.organization.create({ data: { key, name: key } });
  await prisma.membership.create({ data: { userId, organizationId: organization.id } });
  await prisma.organizationSetting.create({
    data: { organizationId: organization.id, key: STOREFRONT_URL_KEY, value: storefront },
  });
}

async function follow(token: string, headers: Record<string, string> = {}, query = "") {
  const res = await app.inject({
    method: "GET",
    url: `/auth/verify-email/${token}${query}`,
    headers,
  });
  expect(res.statusCode, res.body).toBe(302);
  return res.headers.location;
}

describe("GET /auth/verify-email/{token} — EL1 — an operator", () => {
  it("🔴 lands on the panel with the outcome", async () => {
    expect(await follow((await changing("ADMIN")).token)).toBe(
      `${PANEL}/account?emailStatus=changed`,
    );
    expect(await follow((await changing("ADMIN", -hour)).token)).toBe(
      `${PANEL}/account?emailStatus=expired`,
    );
    await prisma.user.create({
      data: {
        email: "fresh@example.test",
        role: "ADMIN",
        emailVerificationTokenHash: hashOpaqueToken("verify-token"),
        emailVerificationExpiresAt: new Date(Date.now() + hour),
      },
    });
    expect(await follow("verify-token")).toBe(`${PANEL}/account?emailStatus=verified`);
  });
});

describe("GET /auth/verify-email/{token} — #341 — what a guest left under the new address", () => {
  const aDeliveryTo = (recipient: string) =>
    prisma.notificationDelivery.create({
      data: {
        eventKey: "order.placed",
        channelType: "SMTP",
        audience: "USER",
        recipient,
        recipientKind: "ANONYMOUS",
      },
    });

  it("🔴 is the account's once the change link proves it, and not before", async () => {
    const { token, user } = await changing("CUSTOMER");
    const theirs = await aDeliveryTo(user.pendingEmail!);
    const another = await aDeliveryTo("somebody@example.test");
    const ownerOf = async (id: string) =>
      (await prisma.notificationDelivery.findUniqueOrThrow({ where: { id } })).userId;
    expect(await ownerOf(theirs.id)).toBeNull();

    await follow(token);

    expect(await ownerOf(theirs.id)).toBe(user.id);
    expect(await ownerOf(another.id)).toBeNull();
  });

  it("stays a guest's when the link has lapsed", async () => {
    const { token, user } = await changing("CUSTOMER", -hour);
    const { id } = await aDeliveryTo(user.pendingEmail!);
    await follow(token);
    expect(
      (await prisma.notificationDelivery.findUniqueOrThrow({ where: { id } })).userId,
    ).toBeNull();
  });
});

describe("GET /auth/verify-email/{token} — EL2 — a customer", () => {
  it("🔴 lands on the storefront of the organisation they belong to", async () => {
    // The setting has to be in the registry for an organisation to override it.
    await prisma.setting.upsert({
      where: { key: STOREFRONT_URL_KEY },
      create: {
        key: STOREFRONT_URL_KEY,
        group: "seo",
        label: "Storefront",
        type: "URL",
        value: "",
      },
      update: {},
    });
    const one = await changing("CUSTOMER");
    await shopOf(one.user.id, "https://second.example.test");
    expect(await follow(one.token)).toBe(
      "https://second.example.test/email-verified?status=changed",
    );

    const several = await changing("CUSTOMER");
    await shopOf(several.user.id, "https://second.example.test");
    await shopOf(several.user.id, "https://third.example.test");
    expect(await follow(several.token)).toBe(`${SHOP}/email-verified?status=changed`);
  });

  it("lands on the instance's when they belong to none", async () => {
    expect(await follow((await changing("CUSTOMER")).token)).toBe(
      `${SHOP}/email-verified?status=changed`,
    );
  });
});

describe("GET /auth/verify-email/{token} — EL3, EL4 — what does not decide", () => {
  it("a token nobody holds lands on the instance's storefront", async () => {
    expect(await follow("nobody-holds-this")).toBe(`${SHOP}/email-verified?status=invalid`);
  });

  it("🔒 the request cannot choose where it lands", async () => {
    const elsewhere = {
      host: "evil.example.test",
      "x-forwarded-host": "evil.example.test",
      referer: "https://evil.example.test/",
      origin: SHOP,
    };
    const query = "?returnTo=https%3A%2F%2Fevil.example.test&redirect=https%3A%2F%2Fevil.test";
    expect(await follow((await changing("CUSTOMER")).token, elsewhere, query)).toBe(
      `${SHOP}/email-verified?status=changed`,
    );
    expect(await follow((await changing("ADMIN")).token, elsewhere, query)).toBe(
      `${PANEL}/account?emailStatus=changed`,
    );
  });
});

describe("GET /auth/verify-email/{token} — EL5 — no panel address configured", () => {
  it("an operator lands where a customer does", async () => {
    const { emailLinkLanding } = await import("../../../src/services/auth/email-link-landing.js");
    const { user } = await changing("ADMIN");
    expect(
      await emailLinkLanding(user, "changed", { PUBLIC_APP_URL: "http://localhost:4000" }),
    ).toBe(`${SHOP}/email-verified?status=changed`);
  });
});
