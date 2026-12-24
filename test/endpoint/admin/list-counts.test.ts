import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import listCountsPlugin, { MAX_LIST_COUNTS } from "../../../src/plugins/list-counts.plugin.js";
import { ROOT_ORGANIZATION_ID } from "../../../src/services/organization/constants.js";
import { asAdmin, asOperatorIn, asUser } from "../../helpers/actors.js";
import { setFeature } from "../../helpers/features.js";

/**
 * Named counts beside a list (#222): `?counts=`.
 *
 * A count is the list called again with the filters its name stands for, so the
 * claim under test is always the same one: the number equals the rows the list
 * answers, for this caller.
 */

const { buildApp } = await import("../../../src/app.js");
const { countThrough } = await import("../../../src/services/admin/list-count.js");
const { prisma, resetDatabase, seedClaimWorkflowForTest, seedOrderWorkflowForTest } =
  await import("../../helpers/db.js");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await setFeature("webhooks", true);
  await setFeature("wallet", true);
  await seedOrderWorkflowForTest();
  await seedClaimWorkflowForTest();
});

const DAY = 86_400_000;
const past = new Date(Date.now() - DAY);
const future = new Date(Date.now() + DAY);
let sequence = 0;
const next = (prefix = "row") => `${prefix}_${(sequence += 1)}`;

interface Page {
  total: number;
  counts?: Record<string, number | null>;
}
async function read(
  cookie: string | undefined,
  url: string,
  headers: Record<string, string> = {},
): Promise<Page> {
  const res = await app.inject({ method: "GET", url, headers: { cookie, ...headers } });
  expect(res.statusCode, `${url}: ${res.body}`).toBe(200);
  return res.json<Page>();
}

/** Every list that names counts, with the names, as the published document says them. */
function listsWithCounts(): { url: string; names: string[] }[] {
  const document = app.swagger() as unknown as {
    paths: Record<
      string,
      { get?: { parameters?: { name: string; schema: { pattern?: string } }[] } }
    >;
  };
  return Object.entries(document.paths).flatMap(([url, { get }]) => {
    const pattern = get?.parameters?.find((p) => p.name === "counts")?.schema.pattern;
    return pattern ? [{ url, names: pattern.slice(4, pattern.indexOf(")")).split("|") }] : [];
  });
}

describe("GET lists — ?counts= (#222)", () => {
  it("🔴 every name every list declares is counted", async () => {
    const { cookie } = await asAdmin(app);
    const lists = listsWithCounts();
    expect(lists.length).toBeGreaterThanOrEqual(19);
    for (const { url, names } of lists) {
      const { counts } = await read(cookie, `${url}?counts=${names.join(",")}`);
      // A null here is a filter the list declares and cannot answer.
      expect(counts, url).toEqual(
        Object.fromEntries(names.map((name) => [name, expect.any(Number)])),
      );
    }
  });

  it("a count is the list's own total, and the page's filters do not narrow it", async () => {
    const { cookie } = await asAdmin(app);
    const campaign = (data: { startsAt?: Date; endsAt?: Date; isActive?: boolean }) =>
      prisma.campaign.create({
        data: { key: next(), name: "Sale", discountKind: "PERCENT", value: 10, ...data },
      });
    await campaign({});
    await campaign({ startsAt: past, endsAt: future });
    await campaign({ startsAt: future });
    await campaign({ endsAt: past });
    await campaign({ isActive: false, startsAt: future });

    const page = await read(
      cookie,
      "/admin/campaigns?counts=running,scheduled,ended,off&q=no-such-name",
    );
    expect(page).toMatchObject({
      total: 0,
      counts: { running: 2, scheduled: 1, ended: 1, off: 1 },
    });
    for (const [state, count] of Object.entries(page.counts!)) {
      expect((await read(cookie, `/admin/campaigns?state=${state}`)).total, state).toBe(count);
    }
    expect(await read(cookie, "/admin/campaigns")).not.toHaveProperty("counts");
  });

  it("an unknown name is refused, and so are more than the most", async () => {
    const { cookie } = await asAdmin(app);
    const ask = (counts: string) =>
      app.inject({ method: "GET", url: `/admin/campaigns?counts=${counts}`, headers: { cookie } });
    expect((await ask("runing")).statusCode).toBe(400);
    expect((await ask("")).statusCode).toBe(400);
    expect(
      (
        await ask(
          Array(MAX_LIST_COUNTS + 1)
            .fill("off")
            .join(","),
        )
      ).statusCode,
    ).toBe(400);
  });

  it("🔒 counts the acting organisation's rows only", async () => {
    const other = await prisma.organization.create({ data: { key: next("org"), name: "Other" } });
    const form = (organizationId: string) =>
      prisma.form.create({
        data: { organizationId, slug: next("form"), title: "F", status: "PUBLISHED" },
      });
    await form(ROOT_ORGANIZATION_ID);
    await form(ROOT_ORGANIZATION_ID);
    await form(other.id);
    const operator = await asOperatorIn(app, other, ["forms:manage"]);
    const url = "/admin/forms?counts=published,drafts";
    expect((await read(operator.cookie, url, operator.headers)).counts).toEqual({
      published: 1,
      drafts: 0,
    });
    expect((await read((await asAdmin(app)).cookie, url)).counts).toEqual({
      published: 2,
      drafts: 0,
    });
  });

  it("🔒 a count skips the rate limit and nothing else: the permission and the organisation hold", async () => {
    const other = await prisma.organization.create({ data: { key: next("org"), name: "Other" } });
    for (const organizationId of [ROOT_ORGANIZATION_ID, ROOT_ORGANIZATION_ID, other.id]) {
      await prisma.form.create({
        data: { organizationId, slug: next("form"), title: "F", status: "PUBLISHED" },
      });
    }
    const page = "/admin/forms?counts=published";
    const without = await asOperatorIn(app, other, ["media:manage"]);
    const refused = await app.inject({ method: "GET", url: page, headers: without.headers });
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).not.toHaveProperty("counts");

    // The inner read itself, as each of them: what answers when the page's own
    // checks are not in front of it.
    const count = (headers: Record<string, string>) =>
      countThrough(app, "/admin/forms", { status: "PUBLISHED" }, headers);
    expect(await count(without.headers)).toBeNull();
    expect(await count({})).toBeNull();
    const theirs = await asOperatorIn(app, other, ["forms:manage"]);
    expect(await count(theirs.headers)).toBe(1);
    expect(await count({ cookie: (await asAdmin(app)).cookie! })).toBe(2);
  });

  it("🔴 entries with a date to go live, or to be taken down, beside the state they are in", async () => {
    const { cookie } = await asAdmin(app);
    const type = await prisma.contentType.create({
      data: { key: next("type"), name: "T", kind: "COLLECTION" },
    });
    const entry = (data: object) =>
      prisma.entry.create({
        data: { contentTypeId: type.id, title: "E", slug: next("e"), data: {}, ...data },
      });
    const draft = await entry({ scheduledPublishAt: future });
    await entry({});
    const live = await entry({ status: "PUBLISHED", scheduledUnpublishAt: future });
    const names = "drafts,published,toPublish,toUnpublish";
    expect((await read(cookie, `/admin/entries?counts=${names}`)).counts).toEqual({
      drafts: 2,
      published: 1,
      toPublish: 1,
      toUnpublish: 1,
    });
    const ids = async (query: string) =>
      (
        (await read(cookie, `/admin/entries?${query}`)) as unknown as { entries: { id: string }[] }
      ).entries.map((row) => row.id);
    expect(await ids("schedule=publish")).toEqual([draft.id]);
    expect(await ids("schedule=unpublish&status=PUBLISHED")).toEqual([live.id]);
    expect(await ids("schedule=unpublish&status=DRAFT")).toEqual([]);
  });

  it("price lists in force, by their window", async () => {
    const { cookie } = await asAdmin(app);
    await prisma.currency.upsert({
      where: { code: "EUR" },
      create: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2 },
      update: {},
    });
    const list = (data: { validFrom?: Date; validTo?: Date; isActive?: boolean }) =>
      prisma.priceList.create({ data: { key: next(), name: "L", currencyCode: "EUR", ...data } });
    await list({});
    await list({ validFrom: future });
    await list({ validTo: past });
    await list({ isActive: false });
    expect(
      (await read(cookie, "/admin/commerce/price-lists?counts=running,scheduled,ended,off")).counts,
    ).toEqual({ running: 1, scheduled: 1, ended: 1, off: 1 });
  });

  it("orders that need work: paid and not finished, and beside a status it narrows", async () => {
    const { cookie } = await asAdmin(app);
    const order = (stateKey: string) =>
      prisma.order.create({
        data: {
          organizationId: ROOT_ORGANIZATION_ID,
          orderNumber: next("O"),
          email: "a@x.com",
          stateKey,
          subtotalCents: 0,
          totalCents: 0,
          netCents: 0,
          vatCents: 0,
        },
      });
    const states = await prisma.orderState.findMany();
    for (const state of states) await order(state.key);
    const working = states.filter((state) => state.category === "PROCESSING").length;
    expect(working).toBeGreaterThan(1);
    expect((await read(cookie, "/admin/orders?counts=needsWork")).counts).toEqual({
      needsWork: working,
    });
    const finished = states.find((state) => state.category === "COMPLETED")!.key;
    expect((await read(cookie, `/admin/orders?needsWork=true&status=${finished}`)).total).toBe(0);
    expect((await read(cookie, `/admin/orders?status=${finished}`)).total).toBe(1);
  });

  it("claims open and closed, by what their state is for", async () => {
    const { cookie } = await asAdmin(app);
    const customer = await asUser(app);
    const order = await prisma.order.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        orderNumber: next("O"),
        email: "a@x.com",
        subtotalCents: 0,
        totalCents: 0,
        netCents: 0,
        vatCents: 0,
      },
    });
    const states = await prisma.claimState.findMany();
    const reason = await prisma.claimReason.findFirstOrThrow();
    for (const state of states) {
      await prisma.claim.create({
        data: {
          claimNumber: next("CLM"),
          orderId: order.id,
          userId: customer.id,
          email: "a@x.com",
          reasonKey: reason.key,
          stateKey: state.key,
          raisedAt: past,
        },
      });
    }
    const open = states.filter((s) => ["RAISED", "PROCESSING"].includes(s.category)).length;
    expect((await read(cookie, "/admin/claims?counts=open,closed")).counts).toEqual({
      open,
      closed: states.length - open,
    });
  });

  it("cases waiting: sent in, and not in a state that finishes them", async () => {
    const { cookie } = await asAdmin(app);
    const customer = await asUser(app);
    const type = await prisma.contentType.create({
      data: {
        key: next("permit"),
        name: "Permit",
        kind: "COLLECTION",
        config: {
          case: {
            enabled: true,
            statuses: ["draft", "submitted", "done"],
            terminalStatuses: ["done"],
          },
        },
      },
    });
    const file = (status: string, submittedAt: Date | null) =>
      prisma.case.create({
        data: {
          organizationId: ROOT_ORGANIZATION_ID,
          userId: customer.id,
          contentTypeId: type.id,
          trackingCode: next("T").toUpperCase(),
          status,
          submittedAt,
          data: {},
        },
      });
    await file("draft", null);
    await file("submitted", past);
    await file("done", past);
    expect((await read(cookie, "/admin/cases?counts=waiting")).counts).toEqual({ waiting: 1 });
    expect((await read(cookie, "/admin/cases?waiting=true&status=done")).total).toBe(0);
  });

  it("service clients with a key that works now", async () => {
    const { cookie } = await asAdmin(app);
    const client = (keys: { expiresAt?: Date; revokedAt?: Date }[]) =>
      prisma.serviceClient.create({
        data: {
          key: next("client"),
          name: "C",
          createdById: "operator-1",
          keys: {
            create: keys.map((key) => ({ prefix: next("p"), secretHash: next("h"), ...key })),
          },
        },
      });
    await client([{}, { revokedAt: past }]);
    await client([{ expiresAt: past }, { revokedAt: past }]);
    await client([]);
    expect(
      (await read(cookie, "/admin/service-clients?counts=withLiveKeys,withoutLiveKeys")).counts,
    ).toEqual({ withLiveKeys: 1, withoutLiveKeys: 2 });
  });

  it("webhooks on, off, and on but failing", async () => {
    const { cookie } = await asAdmin(app);
    const hook = (enabled: boolean, failingSince: Date | null) =>
      prisma.webhookSubscription.create({
        data: {
          url: `https://${next("h").replace("_", "-")}.example.com/`,
          events: ["order.placed"],
          secret: "sealed",
          createdById: "operator-1",
          enabled,
          failingSince,
        },
      });
    await hook(true, null);
    await hook(true, past);
    await hook(false, past);
    expect((await read(cookie, "/admin/webhooks?counts=on,off,failing")).counts).toEqual({
      on: 2,
      off: 1,
      failing: 1,
    });
  });

  it("payments marked for an operator, whatever the mark", async () => {
    const { cookie } = await asAdmin(app);
    for (const opsFlag of ["amount_mismatch", "late", null]) {
      await prisma.paymentTransaction.create({
        data: { providerKey: "manual", amountMinor: 1000, currencyCode: "EUR", opsFlag },
      });
    }
    expect((await read(cookie, "/admin/payments/transactions?counts=flagged")).counts).toEqual({
      flagged: 2,
    });
  });

  it("what is on and off: content types, profile fields, report schedules, roles", async () => {
    const admin = await asAdmin(app);
    const { cookie } = admin;
    const before = await read(cookie, "/admin/content-types?counts=active,inactive");
    await prisma.contentType.create({
      data: { key: next("type"), name: "T", kind: "COLLECTION", isActive: false },
    });
    expect((await read(cookie, "/admin/content-types?counts=active,inactive")).counts).toEqual({
      active: before.counts!.active,
      inactive: before.counts!.inactive! + 1,
    });

    // The plain list leaves the ones switched off out; asking for them shows them.
    await prisma.profileFieldDefinition.create({
      data: { key: next("field"), type: "text", label: "F", isActive: false },
    });
    expect(await read(cookie, "/admin/profile-fields?counts=inactive")).toMatchObject({
      total: 0,
      counts: { inactive: 1 },
    });

    for (const isEnabled of [true, false, false]) {
      await prisma.reportSchedule.create({
        data: {
          organizationId: ROOT_ORGANIZATION_ID,
          createdById: admin.id,
          name: next("S"),
          reportKey: "commerce.sales_by_period",
          cadence: "DAILY",
          signature: next("sig"),
          nextRunAt: future,
          isEnabled,
        },
      });
    }
    expect((await read(cookie, "/admin/report-schedules?counts=on,off")).counts).toEqual({
      on: 1,
      off: 2,
    });

    await prisma.role.create({ data: { key: next("custom"), name: "Custom" } });
    const system = await prisma.role.count({ where: { isSystem: true } });
    expect((await read(cookie, "/admin/roles?counts=system,custom")).counts).toEqual({
      system,
      custom: (await prisma.role.count()) - system,
    });
  });
});

describe("GET /admin/media — withSize (#222)", () => {
  it("adds up every asset the filters match, in the acting organisation", async () => {
    const { cookie } = await asAdmin(app);
    const other = await prisma.organization.create({ data: { key: next("org"), name: "Other" } });
    const asset = (organizationId: string, kind: "IMAGE" | "RAW", sizeBytes: number) => {
      const tag = next("a");
      return prisma.asset.create({
        data: {
          organizationId,
          kind,
          storageKey: `media/${tag}`,
          mimeType: kind === "IMAGE" ? "image/png" : "application/pdf",
          sizeBytes,
          originalName: tag,
          checksum: tag.padEnd(64, "0"),
        },
      });
    };
    await asset(ROOT_ORGANIZATION_ID, "IMAGE", 100);
    await asset(ROOT_ORGANIZATION_ID, "IMAGE", 20);
    await asset(ROOT_ORGANIZATION_ID, "RAW", 3);
    await asset(other.id, "IMAGE", 5000);
    expect(await read(cookie, "/admin/media?withSize=true&kind=IMAGE&pageSize=1")).toMatchObject({
      total: 2,
      totalBytes: 120,
    });
    expect(await read(cookie, "/admin/media?withSize=true")).toMatchObject({ totalBytes: 123 });
    expect(await read(cookie, "/admin/media")).not.toHaveProperty("totalBytes");
  });
});

describe("the list-counts plugin", () => {
  const schema = {
    querystring: { type: "object", properties: { state: { type: "string" } } },
    response: { 200: { type: "object", properties: { total: { type: "integer" } } } },
  };
  async function withList(filters: Record<string, string>) {
    const small = Fastify();
    await small.register(listCountsPlugin);
    small.get<{ Querystring: { state?: string } }>(
      "/things",
      { schema, config: { listCounts: { some: filters } } },
      async (request, reply) =>
        request.query.state === "broken" ? reply.code(500).send({}) : { total: 4 },
    );
    return small;
  }

  it("🔴 a name for a filter the list has not stops the boot", async () => {
    await expect(withList({ stat: "on" })).rejects.toThrow(/"some" filters by "stat"/);
  });

  it("a count that fails is null, and the page is served", async () => {
    const small = await withList({ state: "broken" });
    const res = await small.inject({ method: "GET", url: "/things?counts=some" });
    expect([res.statusCode, res.json()]).toEqual([200, { total: 4, counts: { some: null } }]);
    await small.close();
  });
});
