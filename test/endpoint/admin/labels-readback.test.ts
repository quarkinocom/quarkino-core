import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));
const { makeQueueMocks } = await import("../../helpers/queue-mocks.js");
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asOperatorIn } = await import("../../helpers/actors.js");
const { anAssetIn } = await import("../../helpers/assets.js");
const { makeCoupon } = await import("../../helpers/coupons.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");

/**
 * F-230 — a label can be read back and searched.
 *
 * A label could be put on thirteen kinds of record and then never seen again:
 * the detail did not carry it and no list could ask for it. Every kind that has
 * an admin detail now answers `labels` beside the record, and every admin list
 * of those kinds takes `?label=<key>`. The fixtures are one record per kind, one
 * of them marked and one not, so a filter that ignored its argument shows up as
 * two rows where one is expected.
 */

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
});

const unique = () => Math.random().toString(36).slice(2, 10);

type Maker = (organizationId?: string) => Promise<string>;

const contentType = () =>
  prisma.contentType.create({
    data: { key: `t-${unique()}`, name: "T", kind: "COLLECTION", config: {} },
  });

const MAKERS: Record<string, Maker> = {
  users: async () =>
    (await prisma.user.create({ data: { email: `u-${unique()}@x.test`, role: "CUSTOMER" } })).id,
  orders: async (organizationId = ROOT_ORGANIZATION_ID) =>
    (
      await prisma.order.create({
        data: {
          organizationId,
          orderNumber: `LB-${unique()}`,
          email: "buyer@example.com",
          subtotalCents: 1000,
          totalCents: 1000,
          netCents: 820,
          vatCents: 180,
        },
      })
    ).id,
  entries: async (organizationId = ROOT_ORGANIZATION_ID) => {
    const type = await contentType();
    const slug = `e-${unique()}`;
    return (
      await prisma.entry.create({
        data: {
          organizationId,
          contentTypeId: type.id,
          title: slug,
          slug,
          urlEncode: `u-${slug}`,
          data: {},
        },
      })
    ).id;
  },
  submissions: async (organizationId = ROOT_ORGANIZATION_ID) => {
    const form = await prisma.form.create({
      data: { organizationId, slug: `f-${unique()}`, title: "F" },
    });
    return (
      await prisma.formSubmission.create({
        data: {
          organizationId,
          formId: form.id,
          contactEmail: `c-${unique()}@x.test`,
          valuesJson: {},
          status: "NEW",
        },
      })
    ).id;
  },
  coupons: async (organizationId = ROOT_ORGANIZATION_ID) =>
    (await makeCoupon({ data: { organizationId, code: `LB${unique().toUpperCase()}` } })).id,
  taxonomies: async () =>
    (await prisma.taxonomy.create({ data: { key: `tx-${unique()}`, name: "Tx" } })).id,
  media: async (organizationId = ROOT_ORGANIZATION_ID) => anAssetIn(organizationId, "IMAGE"),
  forms: async (organizationId = ROOT_ORGANIZATION_ID) =>
    (await prisma.form.create({ data: { organizationId, slug: `f-${unique()}`, title: "F" } })).id,
  specs: async () =>
    (await prisma.specForm.create({ data: { key: `sf-${unique()}`, name: "Specs" } })).id,
  cases: async (organizationId = ROOT_ORGANIZATION_ID) => {
    const owner = await prisma.user.create({
      data: { email: `o-${unique()}@x.test`, role: "CUSTOMER" },
    });
    const type = await contentType();
    return (
      await prisma.case.create({
        data: {
          organizationId,
          userId: owner.id,
          contentTypeId: type.id,
          status: "draft",
          trackingCode: `CASE-${unique()}`,
          data: {},
        },
      })
    ).id;
  },
  ugc: async (organizationId = ROOT_ORGANIZATION_ID) => {
    const type = await contentType();
    const slug = `e-${unique()}`;
    const entry = await prisma.entry.create({
      data: {
        organizationId,
        contentTypeId: type.id,
        title: slug,
        slug,
        urlEncode: `u-${slug}`,
        data: {},
      },
    });
    return (
      await prisma.ugcPost.create({
        data: {
          organizationId,
          kind: "COMMENT",
          entryId: entry.id,
          status: "PENDING",
          bodySource: "hello",
          bodyHtml: "<p>hello</p>",
          authorName: "Ada",
          authorEmail: `ada-${unique()}@x.test`,
        } as never,
      })
    ).id;
  },
};

/** The resource, its list, its detail, and where the list's rows and the detail's record sit. */
const SURFACES: {
  resource: string;
  list: string;
  detailPath: string;
  detail: (id: string) => string;
  rows: string;
}[] = [
  {
    resource: "users",
    list: "/admin/users/",
    detailPath: "/admin/users/{id}",
    detail: (id) => `/admin/users/${id}`,
    rows: "users",
  },
  {
    resource: "orders",
    list: "/admin/orders/",
    detailPath: "/admin/orders/{id}",
    detail: (id) => `/admin/orders/${id}`,
    rows: "orders",
  },
  {
    resource: "entries",
    list: "/admin/entries/",
    detailPath: "/admin/entries/{id}",
    detail: (id) => `/admin/entries/${id}`,
    rows: "entries",
  },
  {
    resource: "submissions",
    list: "/admin/submissions/",
    detailPath: "/admin/submissions/{id}",
    detail: (id) => `/admin/submissions/${id}`,
    rows: "submissions",
  },
  {
    resource: "coupons",
    list: "/admin/coupons/",
    detailPath: "/admin/coupons/{id}",
    detail: (id) => `/admin/coupons/${id}`,
    rows: "coupons",
  },
  {
    resource: "taxonomies",
    list: "/admin/taxonomies/",
    detailPath: "/admin/taxonomies/{id}",
    detail: (id) => `/admin/taxonomies/${id}`,
    rows: "taxonomies",
  },
  {
    resource: "media",
    list: "/admin/media/",
    detailPath: "/admin/media/{id}",
    detail: (id) => `/admin/media/${id}`,
    rows: "assets",
  },
  {
    resource: "forms",
    list: "/admin/forms/",
    detailPath: "/admin/forms/{id}",
    detail: (id) => `/admin/forms/${id}`,
    rows: "forms",
  },
  {
    resource: "specs",
    list: "/admin/spec-forms/",
    detailPath: "/admin/spec-forms/{id}",
    detail: (id) => `/admin/spec-forms/${id}`,
    rows: "forms",
  },
  {
    resource: "cases",
    list: "/admin/cases/",
    detailPath: "/admin/cases/{id}",
    detail: (id) => `/admin/cases/${id}`,
    rows: "items",
  },
  {
    resource: "ugc",
    list: "/admin/ugc/",
    detailPath: "/admin/ugc/{id}",
    detail: (id) => `/admin/ugc/${id}`,
    rows: "items",
  },
];

const idsOf = (body: Record<string, unknown>, rows: string): string[] =>
  (body[rows] as { id: string }[]).map((row) => row.id);

describe.each(SURFACES)(
  "GET $list and GET $detailPath — F-230: labels read back and searched ($resource)",
  ({ resource, list, detail, rows }) => {
    it(`🔴 F-230: ${resource} answer their labels and take ?label=`, async () => {
      const admin = await asAdmin(app);
      const H = { cookie: admin.cookie };
      const marked = await MAKERS[resource]!();
      const other = await MAKERS[resource]!();
      const label = await prisma.label.create({
        data: { key: `lb-${unique()}`, name: "Watch", colour: "#aa0000", applicableOwnerTypes: [] },
      });
      await prisma.labelAssignment.create({
        data: { labelId: label.id, ownerType: resource, ownerId: marked, assignedById: admin.id },
      });

      const seen = await app.inject({ method: "GET", url: detail(marked), headers: H });
      expect(seen.statusCode, seen.body.slice(0, 200)).toBe(200);
      expect(seen.json().labels).toEqual([
        expect.objectContaining({ key: label.key, name: "Watch", colour: "#aa0000" }),
      ]);
      const plain = await app.inject({ method: "GET", url: detail(other), headers: H });
      expect(plain.json().labels).toEqual([]);

      const found = await app.inject({
        method: "GET",
        url: `${list}?label=${label.key}&pageSize=100`,
        headers: H,
      });
      expect(found.statusCode, found.body.slice(0, 200)).toBe(200);
      expect(idsOf(found.json(), rows)).toEqual([marked]);
      expect(found.json().total).toBe(1);

      const unknown = await app.inject({
        method: "GET",
        url: `${list}?label=no-such-label&pageSize=100`,
        headers: H,
      });
      expect(unknown.statusCode).toBe(200);
      expect(idsOf(unknown.json(), rows)).toEqual([]);
      expect(unknown.json().total).toBe(0);
    });
  },
);

describe("GET /admin/entries/{id} — #356: a label kept for other operators is shown, flagged", () => {
  it("🔴 shows it with `canApply: false`, as the records read does, and its filter finds the record", async () => {
    const operator = await asAdmin(app);
    const colleague = await prisma.user.create({
      data: { email: `c-${unique()}@x.test`, role: "ADMIN" },
    });
    const entry = await MAKERS.entries!();
    const kept = await prisma.label.create({
      data: { key: `kept-${unique()}`, name: "Kept", applicableOwnerTypes: [] },
    });
    await prisma.labelOperator.create({ data: { labelId: kept.id, userId: colleague.id } });
    await prisma.labelAssignment.create({
      data: { labelId: kept.id, ownerType: "entries", ownerId: entry, assignedById: operator.id },
    });
    const H = { cookie: operator.cookie };

    const detail = await app.inject({ method: "GET", url: `/admin/entries/${entry}`, headers: H });
    expect(detail.json().labels).toEqual([
      expect.objectContaining({ key: kept.key, name: "Kept", canApply: false }),
    ]);
    // The same chips whichever call draws them, and nobody told whose the label is.
    const read = await app.inject({
      method: "GET",
      url: `/admin/labels/records/entries/${entry}`,
      headers: H,
    });
    const chips = (body: { labels: { key: string; canApply: boolean }[] }) =>
      body.labels.map(({ key, canApply }) => ({ key, canApply }));
    expect(chips(detail.json())).toEqual(chips(read.json()));
    expect(detail.body).not.toContain(colleague.id);
    const filtered = await app.inject({
      method: "GET",
      url: `/admin/entries/?label=${kept.key}`,
      headers: H,
    });
    expect(filtered.json().total).toBe(1);
  });
});

describe("GET /admin/orders/ — F-230: the label filter keeps the organisation's rules", () => {
  it("🔒 never returns another organisation's marked order", async () => {
    const a = await prisma.organization.create({ data: { key: `org-a-${unique()}`, name: "A" } });
    const b = await prisma.organization.create({ data: { key: `org-b-${unique()}`, name: "B" } });
    const operator = await asOperatorIn(app, a, ["orders:manage", "content:manage"]);
    const ours = await MAKERS.orders!(a.id);
    const theirs = await MAKERS.orders!(b.id);
    const label = await prisma.label.create({
      data: { key: `lb-${unique()}`, name: "Watch", applicableOwnerTypes: [] },
    });
    await prisma.labelAssignment.createMany({
      data: [
        { labelId: label.id, ownerType: "orders", ownerId: ours, assignedById: operator.id },
        { labelId: label.id, ownerType: "orders", ownerId: theirs, assignedById: operator.id },
      ],
    });
    const res = await app.inject({
      method: "GET",
      url: `/admin/orders/?label=${label.key}`,
      headers: operator.headers,
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(idsOf(res.json(), "orders")).toEqual([ours]);
  });
});

describe("GET /admin/cases/documents — F-230: case documents can be searched by label", () => {
  it("takes ?label= like the lists beside it", async () => {
    const admin = await asAdmin(app);
    const owner = await prisma.user.create({
      data: { email: `o-${unique()}@x.test`, role: "CUSTOMER" },
    });
    const type = await contentType();
    const kase = await prisma.case.create({
      data: {
        userId: owner.id,
        contentTypeId: type.id,
        status: "draft",
        trackingCode: `CASE-${unique()}`,
        data: {},
      },
    });
    const make = async () =>
      (
        await prisma.caseDocument.create({
          data: {
            userId: owner.id,
            caseId: kase.id,
            type: "identity",
            assetId: await anAssetIn(ROOT_ORGANIZATION_ID, "RAW"),
          },
        })
      ).id;
    const marked = await make();
    await make();
    const label = await prisma.label.create({
      data: { key: `lb-${unique()}`, name: "Check", applicableOwnerTypes: [] },
    });
    await prisma.labelAssignment.create({
      data: {
        labelId: label.id,
        ownerType: "case_documents",
        ownerId: marked,
        assignedById: admin.id,
      },
    });
    const res = await app.inject({
      method: "GET",
      url: `/admin/cases/documents?label=${label.key}`,
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(idsOf(res.json(), "items")).toEqual([marked]);
  });
});
