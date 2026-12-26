import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/services/notifications/notify.js", () => ({
  notify: vi.fn().mockResolvedValue(undefined),
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { asAdmin, asOperatorIn } = await import("../helpers/actors.js");
const { setFeature } = await import("../helpers/features.js");
const { makeProduct, seedShop } = await import("../endpoint/checkout/_fixtures.js");
const { markActedOnByOwner } = await import("../../src/repositories/order/order.repository.js");
const { ensureImplicitUnit } =
  await import("../../src/repositories/catalog/product-unit.repository.js");
const { linkVerifiedAddressHistory } =
  await import("../../src/services/notifications/history-linking.js");
const { isPersonOf, personOf } = await import("../../src/services/user/person-reach.js");

/**
 * Whose people an operator sees (#222): two organisations, a customer of each
 * and one of both.
 *
 * 🔴 The second half is the attack. A relation opens a person's page, so an
 * operator who could make one could open every account of the instance: each
 * thing an operator can write about somebody is written here, and the person
 * must stay unseen.
 */

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp({ modules: "all" });
  await app.ready();
});
afterAll(async () => app?.close());

type Org = { id: string; key: string };
let a: Org;
let b: Org;
let n = 0;
const next = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${(n += 1)}`;

beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  await seedShop();
  await setFeature("helpdesk_tickets", true);
  a = await prisma.organization.create({ data: { key: next("a"), name: "A" } });
  b = await prisma.organization.create({ data: { key: next("b"), name: "B" } });
  await prisma.stockLocation.create({
    data: { organizationId: a.id, key: "main", name: "Main", isDefault: true },
  });
});

const person = (firstName: string) =>
  prisma.user.create({
    data: { email: `${next(firstName.toLowerCase())}@account.test`, phone: next("+3"), firstName },
  });
const order = (org: Org, userId: string, over: Record<string, unknown> = {}) =>
  prisma.order.create({
    data: {
      organizationId: org.id,
      orderNumber: next("O"),
      userId,
      email: `${next("typed")}@order.test`,
      subtotalCents: 0,
      totalCents: 0,
      netCents: 0,
      vatCents: 0,
      ...over,
    },
  });
const sees = (org: Org, userId: string) => isPersonOf(userId, org.id);

const lookup = async (headers: Record<string, string>, q: string) => {
  const res = await app.inject({
    method: "GET",
    url: `/admin/orders/drafts/lookup/customers?q=${encodeURIComponent(q)}`,
    headers,
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json().customers as { userId: string; email: string | null; phone: string | null }[];
};

describe("what ties a person to an organisation", () => {
  it("🔴 each organisation sees its own people and the shared one; the instance sees everybody", async () => {
    const [ofA, ofB, ofBoth, ofNobody] = [
      await person("Samira"),
      await person("Samir"),
      await person("Samuel"),
      await person("Samantha"),
    ];
    const acted = { customerActedAt: new Date() };
    await order(a, ofA.id, acted);
    await order(b, ofB.id, acted);
    const sharedInA = await order(a, ofBoth.id, acted);
    const sharedInB = await order(b, ofBoth.id, acted);

    const inA = await asOperatorIn(app, a, ["order_desk:manage"]);
    const inB = await asOperatorIn(app, b, ["order_desk:manage"]);
    const ids = (rows: { userId: string }[]) => rows.map((row) => row.userId).sort();
    const seenByA = await lookup(inA.headers, "Sam");
    const seenByB = await lookup(inB.headers, "Sam");
    expect(ids(seenByA)).toEqual([ofA.id, ofBoth.id].sort());
    expect(ids(seenByB)).toEqual([ofB.id, ofBoth.id].sort());
    const instance = await lookup({ cookie: (await asAdmin(app)).cookie! }, "Sam");
    expect(ids(instance)).toEqual([ofA.id, ofB.id, ofBoth.id, ofNobody.id].sort());
    expect(instance.find((row) => row.userId === ofBoth.id)?.email).toBe(ofBoth.email);

    // The contact details are what each organisation's own order says.
    expect(seenByA.find((row) => row.userId === ofBoth.id)).toMatchObject({
      email: sharedInA.email,
      phone: null,
    });
    expect(seenByB.find((row) => row.userId === ofBoth.id)?.email).toBe(sharedInB.email);

    // And a search by an address held elsewhere confirms nothing.
    expect(await lookup(inA.headers, ofBoth.email!)).toEqual([]);
    expect(await lookup(inA.headers, sharedInB.email!)).toEqual([]);
    expect(ids(await lookup(inA.headers, sharedInA.email!))).toEqual([ofBoth.id]);
  });

  it("a form, a case, a comment, a message to the helpdesk and a membership each count, there only", async () => {
    const type = await prisma.contentType.create({
      data: { key: next("t"), name: "T", kind: "COLLECTION" },
    });
    const entry = await prisma.entry.create({
      data: { organizationId: a.id, contentTypeId: type.id, title: "E", slug: next("e"), data: {} },
    });
    const form = await prisma.form.create({
      data: { organizationId: a.id, slug: next("f"), title: "F" },
    });
    const role = await prisma.role.create({ data: { key: next("r"), name: "R", level: 10 } });
    const post = { organizationId: a.id, entryId: entry.id, bodySource: "hi", bodyHtml: "hi" };
    const ways: Record<string, (userId: string) => Promise<unknown>> = {
      form: (userId) =>
        prisma.formSubmission.create({
          data: {
            organizationId: a.id,
            formId: form.id,
            userId,
            contactEmail: "s@x.test",
            valuesJson: [],
          },
        }),
      "form with a phone and no address": (userId) =>
        prisma.formSubmission.create({
          data: {
            organizationId: a.id,
            formId: form.id,
            userId,
            contactPhone: "+15550002222",
            valuesJson: [],
          },
        }),
      waitlist: async (userId) => {
        const unit = await ensureImplicitUnit(entry.id);
        await prisma.stockWaitlistEntry.create({
          data: { productUnitId: unit.id, userId, unsubscribeToken: next("u") },
        });
      },
      case: (userId) =>
        prisma.case.create({
          data: {
            organizationId: a.id,
            userId,
            contentTypeId: type.id,
            trackingCode: next("T").toUpperCase(),
            data: {},
          },
        }),
      comment: (userId) => prisma.ugcPost.create({ data: { ...post, kind: "COMMENT", userId } }),
      message: async (userId) => {
        const { id } = await prisma.helpdeskConversation.create({
          data: { organizationId: a.id, channel: "portal", requesterUserId: userId },
        });
        await prisma.helpdeskMessage.create({
          data: {
            conversationId: id,
            seq: 1,
            publicSeq: 1,
            authorType: "REQUESTER",
            authorUserId: userId,
            channel: "portal",
            body: "hi",
          },
        });
      },
      membership: (userId) =>
        prisma.membership.create({
          data: { organizationId: a.id, userId, roleId: role.id, status: "ACTIVE" },
        }),
    };
    for (const [way, make] of Object.entries(ways)) {
      const { id } = await person("Lea");
      expect(await sees(a, id), way).toBe(false);
      await make(id);
      expect(await sees(a, id), way).toBe(true);
      expect(await sees(b, id), way).toBe(false);
    }
  });
});

describe("a membership that is over", () => {
  it("ties nobody, suspended or past its date, and ties again when the date is moved", async () => {
    const { id } = await person("Lea");
    const where = { userId_organizationId: { userId: id, organizationId: a.id } };
    await prisma.membership.create({ data: { userId: id, organizationId: a.id } });
    const seenWith = async (data: { status?: "ACTIVE" | "SUSPENDED"; expiresAt?: Date | null }) => {
      await prisma.membership.update({ where, data });
      return sees(a, id);
    };
    const inAnHour = new Date(Date.now() + 3_600_000);
    const anHourAgo = new Date(Date.now() - 3_600_000);
    expect(await seenWith({ expiresAt: inAnHour })).toBe(true);
    expect(await seenWith({ expiresAt: anHourAgo })).toBe(false);
    expect(await seenWith({ expiresAt: null })).toBe(true);
    expect(await seenWith({ status: "SUSPENDED" })).toBe(false);
  });
});

describe("a request to be told when a piece is back", () => {
  it("ties the person while it waits, and shows no address, which may be a copy of the account's", async () => {
    const type = await prisma.contentType.create({
      data: { key: next("t"), name: "T", kind: "COLLECTION" },
    });
    const entry = await prisma.entry.create({
      data: { organizationId: a.id, contentTypeId: type.id, title: "E", slug: next("e"), data: {} },
    });
    const unit = await ensureImplicitUnit(entry.id);
    const { id } = await person("Lea");
    const { email } = await prisma.user.findUniqueOrThrow({ where: { id } });
    await prisma.stockWaitlistEntry.create({
      data: { productUnitId: unit.id, userId: id, email, unsubscribeToken: next("u") },
    });
    expect((await personOf(id, a.id))?.email).toBeNull();
    await prisma.stockWaitlistEntry.updateMany({ data: { unsubscribedAt: new Date() } });
    expect(await sees(a, id)).toBe(false);
  });
});

describe("🔴 an operator cannot make the relation", () => {
  it("not by a draft, a ticket or a membership for an account they do not see", async () => {
    const stranger = await person("Noor");
    const operator = await asOperatorIn(app, a, [
      "order_desk:manage",
      "helpdesk:work",
      "helpdesk:oversee",
    ] as never);
    const product = await makeProduct(next("bag"), 1000);
    await prisma.entry.update({ where: { id: product.id }, data: { organizationId: a.id } });
    const post = (url: string, payload: Record<string, unknown>) =>
      app.inject({ method: "POST", url, headers: operator.headers, payload });

    const draft = await post("/admin/orders/drafts", {
      userId: stranger.id,
      lines: [{ productEntryId: product.id }],
    });
    const nobody = await post("/admin/orders/drafts", {
      userId: "clnever00000000000000000",
      lines: [{ productEntryId: product.id }],
    });
    expect(draft.statusCode, draft.body).toBe(404);
    expect(draft.json()).toEqual(nobody.json());

    const ticket = await post("/admin/helpdesk/tickets", {
      requester: { userId: stranger.id },
      subject: "S",
      body: "B",
      visibility: "PUBLIC",
      clientMessageId: randomUUID(),
    });
    expect(ticket.statusCode, ticket.body).toBe(422);
    expect(await sees(a, stranger.id)).toBe(false);
  });

  it("not by rows an operator's own act leaves: a desk order, a ticket on behalf, an invitation, an official reply", async () => {
    const stranger = await person("Omar");
    const operator = await asOperatorIn(app, a, ["order_desk:manage"]);
    // A desk order naming them, then paid by hand: nothing they did.
    const desk = await order(a, stranger.id, { createdByAdminId: operator.id, paidAt: new Date() });
    // The bearer of its payment link is nobody in particular.
    await markActedOnByOwner(desk.id, operator.id);
    const conversation = await prisma.helpdeskConversation.create({
      data: { organizationId: a.id, channel: "agent", requesterUserId: stranger.id },
    });
    await prisma.helpdeskMessage.create({
      data: {
        conversationId: conversation.id,
        seq: 1,
        publicSeq: 1,
        authorType: "AGENT",
        authorUserId: operator.id,
        channel: "panel",
        body: "hi",
      },
    });
    const type = await prisma.contentType.create({
      data: { key: next("t"), name: "T", kind: "COLLECTION" },
    });
    const entry = await prisma.entry.create({
      data: { organizationId: a.id, contentTypeId: type.id, title: "E", slug: next("e"), data: {} },
    });
    await prisma.ugcPost.create({
      data: {
        organizationId: a.id,
        entryId: entry.id,
        kind: "COMMENT",
        userId: stranger.id,
        isOfficial: true,
        bodySource: "hi",
        bodyHtml: "hi",
      },
    });
    await prisma.organizationInvitation.create({
      data: {
        organizationId: a.id,
        email: stranger.email!,
        tokenHash: next("hash"),
        invitedByUserId: operator.id,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    expect(await sees(a, stranger.id)).toBe(false);

    // Until they act on the order themselves.
    await markActedOnByOwner(desk.id, stranger.id);
    expect(await sees(a, stranger.id)).toBe(true);
  });

  it("not by an order with their address on it, which their next sign-in joins to the account", async () => {
    // Anybody may check out as a guest with any address, a seller in their own
    // shop included, and proving an address joins every order nobody owns. The
    // proof says the address is theirs, not that they placed the order.
    const { id } = await person("Vera");
    const { email } = await prisma.user.findUniqueOrThrow({ where: { id } });
    const typed = await prisma.order.create({
      data: {
        organizationId: a.id,
        orderNumber: next("O"),
        email: email!,
        subtotalCents: 0,
        totalCents: 0,
        netCents: 0,
        vatCents: 0,
      },
    });
    await linkVerifiedAddressHistory(id, email!);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: typed.id } })).userId).toBe(id);
    expect(await sees(a, id)).toBe(false);
  });

  it("not by typing the address of somebody who has an account, which says no more than that", async () => {
    const stranger = await person("Pia");
    const operator = await asOperatorIn(app, a, ["order_desk:manage"]);
    const create = (headers: Record<string, string>, email: string) =>
      app.inject({
        method: "POST",
        url: "/admin/orders/drafts/customers",
        headers,
        payload: { email, firstName: "Typed" },
      });
    const taken = await create(operator.headers, stranger.email!);
    expect(taken.statusCode, taken.body).toBe(409);
    expect(taken.json().error.key).toBe("order_desk.address_has_account");
    expect(taken.body).not.toContain(stranger.id);
    expect(await sees(a, stranger.id)).toBe(false);
    expect(await prisma.personIntroduction.count()).toBe(0);
    // The question was about a person, so it is on the record.
    expect(await prisma.auditLog.count({ where: { action: "order_desk.customer_search" } })).toBe(
      1,
    );

    // Somebody nobody held: made, seen here and nowhere else.
    const made = await create(operator.headers, "new@typed.test");
    expect(made.statusCode, made.body).toBe(201);
    const id = made.json().customer.userId as string;
    expect(await sees(a, id)).toBe(true);
    expect(await sees(b, id)).toBe(false);
    // What they later call themselves elsewhere does not follow them here.
    await prisma.user.update({ where: { id }, data: { email: "moved@account.test" } });
    expect((await lookup(operator.headers, "Typed"))[0]?.email).toBe("new@typed.test");
    expect(await lookup(operator.headers, "moved@account.test")).toEqual([]);

    // The instance's own desk is told to attach to it, as it always was.
    const instance = await create({ cookie: (await asAdmin(app)).cookie! }, stranger.email!);
    expect(instance.json().error.key).toBe("order_desk.customer_exists");
    expect(await prisma.personIntroduction.count()).toBe(1);
  });

  it("a draft for somebody they see never copies the account's own address onto the order", async () => {
    const known = await person("Rosa");
    const held = await order(a, known.id, { customerActedAt: new Date() });
    const operator = await asOperatorIn(app, a, ["order_desk:manage"]);
    const product = await makeProduct(next("bag"), 1000);
    await prisma.entry.update({ where: { id: product.id }, data: { organizationId: a.id } });
    const res = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: operator.headers,
      payload: { userId: known.id, lines: [{ productEntryId: product.id }] },
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.body).not.toContain(known.email);
    expect(res.json().order.email).toBe(held.email);
  });
});
