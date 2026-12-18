import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "../../../src/generated/prisma/client.js";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { createPlan, createPlanCategory } =
  await import("../../../src/services/membership/plan.service.js");
const { activate } = await import("../../../src/services/membership/subscription.service.js");
const { bustEntitlements } = await import("../../../src/lib/cache/entitlement-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");
const { generateStorefrontKey } =
  await import("../../../src/services/organization/storefront-key.service.js");

/**
 * A trail names only the parents its reader may read (F-653).
 *
 * F-054 put the ENTRY of a trail behind the reader's gate: a members-only
 * entry, or another storefront's, is a 404 on the breadcrumb. Its PARENTS were
 * still read with the published-and-unrestricted filter alone, so a public
 * page under a members-only hub printed the hub's title to a guest, and a page
 * on one storefront whose parent field pointed into another organisation
 * printed that organisation's title.
 *
 * Every leak below is shown as two answers to the same reader: the parent's
 * own breadcrumb is a 404, and its title is in the child's trail. Each is
 * paired with a control the gate must not break — the member, or the whole
 * instance — so a fix that empties every trail fails too.
 *
 * The rule the fix follows is the one the climb already had for a draft
 * parent, and the one F-396 gave the tree: walk up from the entry and stop
 * at the first parent the reader may not read. The nodes below it stay; the
 * hidden parent and everything above it go.
 *
 * Unpublished and role-restricted parents were already cut by the repository's
 * public filter; their cases are controls, green before the fix as well.
 */

const MEMBERS_ONLY = "content.read";
const GATED: Prisma.InputJsonObject = { requires_entitlement: MEMBERS_ONLY };

let app: FastifyInstance;
let addresses = 0;
let memberCookie: string;
let outsiderCookie: string;
let betaOrg: string;
let betaStorefront: string;

const uid = () => Math.random().toString(36).slice(2, 10);

const get = (url: string, opts: { cookie?: string; storefront?: string } = {}) =>
  app.inject({
    method: "GET",
    url,
    remoteAddress: `10.65.${Math.floor(++addresses / 250)}.${(addresses % 250) + 1}`,
    headers: {
      ...(opts.cookie ? { cookie: opts.cookie } : {}),
      ...(opts.storefront ? { "x-storefront-key": opts.storefront } : {}),
    },
  });

/** The slugs of a trail, root first, or the status when there is no trail. */
async function trail(url: string, opts: { cookie?: string; storefront?: string } = {}) {
  const res = await get(url, opts);
  if (res.statusCode !== 200) return res.statusCode;
  const body = res.json() as { trail?: { slug: string; title: string }[] };
  return (body.trail ?? []).map((node) => node.slug);
}

/** The titles a whole composed page carries in its breadcrumbs. */
async function pageTrail(url: string, opts: { cookie?: string } = {}) {
  const res = await get(url, opts);
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as { breadcrumbs: { slug: string }[] }).breadcrumbs.map((n) => n.slug);
}

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());

beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  await bustEntitlements();

  const admin = {
    id: "admin_1",
    organizationId: ROOT_ORGANIZATION_ID,
    orgScope: "own_org" as const,
  };
  const categoryId = (await createPlanCategory(admin, { key: "tier", name: "Tier" })).category.id;
  const planId = (
    await createPlan(admin, {
      key: "gold",
      name: "Gold",
      categoryId,
      volumeType: "TIME",
      termUnit: "MONTH",
      termCount: 12,
      entitlements: [MEMBERS_ONLY],
    })
  ).plan.id;

  const member = await asUser(app);
  const outsider = await asUser(app);
  await activate({ userId: member.id, planId, source: "PURCHASED" });
  await bustEntitlements();
  memberCookie = member.cookie;
  outsiderCookie = outsider.cookie;

  const beta = await prisma.organization.create({ data: { key: `beta-${uid()}`, name: "Beta" } });
  betaOrg = beta.id;
  const key = await prisma.storefrontKey.create({
    data: { organizationId: beta.id, key: generateStorefrontKey(), label: "beta" },
  });
  betaStorefront = key.key;
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** A type whose trail climbs the REFERENCE field `parent`. */
async function climbingType(key: string) {
  return prisma.contentType.create({
    data: {
      key,
      name: key,
      kind: "COLLECTION",
      isRoutable: true,
      config: { breadcrumbParentField: "parent" },
    },
  });
}

/** A type whose trail comes from the entry tree. */
async function treeType(key: string) {
  return prisma.contentType.create({
    data: {
      key,
      name: key,
      kind: "COLLECTION",
      isRoutable: true,
      config: { hierarchy: { enabled: true, maxDepth: 5 } },
    },
  });
}

interface EntryOpts {
  data?: Prisma.InputJsonObject;
  status?: "PUBLISHED" | "DRAFT";
  organizationId?: string;
  visibleToRoleIds?: string[];
}

async function makeEntry(contentTypeId: string, slug: string, opts: EntryOpts = {}) {
  const status = opts.status ?? "PUBLISHED";
  return prisma.entry.create({
    data: {
      contentTypeId,
      title: `Title of ${slug}`,
      slug,
      urlEncode: slug,
      locale: "en",
      data: opts.data ?? {},
      status,
      publishedAt: status === "PUBLISHED" ? new Date() : null,
      ...(opts.organizationId ? { organizationId: opts.organizationId } : {}),
      ...(opts.visibleToRoleIds ? { visibleToRoleIds: opts.visibleToRoleIds } : {}),
    },
  });
}

/** A chain climbed by reference, root first: each entry's `parent` names the one before it. */
async function referenceChain(typeId: string, links: [string, EntryOpts?][]) {
  let parentId: string | null = null;
  for (const [slug, opts = {}] of links) {
    const data: Prisma.InputJsonObject = {
      ...(opts.data ?? {}),
      ...(parentId ? { parent: parentId } : {}),
    };
    parentId = (await makeEntry(typeId, slug, { ...opts, data })).id;
  }
}

/** A chain in the entry tree, root first, with the path and depth the tree keeps. */
async function treeChain(typeId: string, links: [string, EntryOpts?][]) {
  let path = "/";
  let parentId: string | null = null;
  let depth = 0;
  for (const [slug, opts = {}] of links) {
    const row = await makeEntry(typeId, slug, opts);
    path = `${path}${row.id}/`;
    await prisma.entry.update({ where: { id: row.id }, data: { parentId, path, depth } });
    parentId = row.id;
    depth += 1;
  }
}

// ---------------------------------------------------------------------------
// The climb by reference field
// ---------------------------------------------------------------------------

describe("GET /content/{typeKey}/{slug}/breadcrumb — F-653: a members-only parent, climbed by reference", () => {
  const url = (slug: string) => `/content/guide/${slug}/breadcrumb`;
  const seed = async () =>
    referenceChain((await climbingType("guide")).id, [
      ["home"],
      ["vault", { data: GATED }],
      ["page"],
    ]);

  it("🔴🔒 F-653 a guest's trail stops below the members-only hub", async () => {
    await seed();
    expect(await trail(url("vault")), "the hub's own trail is closed to a guest").toBe(404);
    expect(await trail(url("page"))).toEqual(["page"]);
  });

  it("🔴🔒 F-653 a signed-in non-member's trail stops below it too", async () => {
    await seed();
    expect(await trail(url("vault"), { cookie: outsiderCookie })).toBe(404);
    expect(await trail(url("page"), { cookie: outsiderCookie })).toEqual(["page"]);
  });

  it("🔒 F-653 a member reads the whole trail (control)", async () => {
    await seed();
    expect(await trail(url("page"), { cookie: memberCookie })).toEqual(["home", "vault", "page"]);
  });

  it("🔒 F-653 a draft or role-restricted parent cuts the trail the same way (control, already true)", async () => {
    const type = await climbingType("guide");
    await referenceChain(type.id, [["home-d"], ["draft-hub", { status: "DRAFT" }], ["page-d"]]);
    await referenceChain(type.id, [
      ["home-r"],
      ["staff-hub", { visibleToRoleIds: ["role_staff"] }],
      ["page-r"],
    ]);
    expect(await trail(url("page-d"))).toEqual(["page-d"]);
    expect(await trail(url("page-r"))).toEqual(["page-r"]);
  });
});

describe("GET /content/{typeKey}/{slug}/breadcrumb — F-653: a parent in another organisation, climbed by reference", () => {
  const url = (slug: string) => `/content/guide/${slug}/breadcrumb`;
  // The admin write path resolves a reference id without narrowing it by
  // organisation (`contentValidationContext`), so a beta operator can point a
  // page's parent field at an id from the root organisation.
  const seed = async () => {
    const type = await climbingType("guide");
    const foreign = await makeEntry(type.id, "root-hub");
    await makeEntry(type.id, "beta-page", {
      organizationId: betaOrg,
      data: { parent: foreign.id },
    });
  };

  it("🔴🔒 F-653 on the beta storefront the root organisation's title is not in the trail", async () => {
    await seed();
    expect(await trail(url("root-hub"), { storefront: betaStorefront })).toBe(404);
    expect(await trail(url("beta-page"), { storefront: betaStorefront })).toEqual(["beta-page"]);
  });

  it("🔒 F-653 read for the whole instance, the trail keeps both (control)", async () => {
    await seed();
    expect(await trail(url("beta-page"))).toEqual(["root-hub", "beta-page"]);
  });
});

describe("GET /content/{typeKey}/{slug}/breadcrumb — F-653: ?via climbs above the named ancestor through the same gate", () => {
  const url = "/content/guide/page/breadcrumb?via=guide:hub";
  const seed = async () => {
    const type = await climbingType("guide");
    const vault = await makeEntry(type.id, "vault", { data: GATED });
    const hub = await makeEntry(type.id, "hub", { data: { parent: vault.id } });
    const page = await makeEntry(type.id, "page");
    await prisma.entryReference.create({
      data: { fromEntryId: page.id, toEntryId: hub.id, fieldKey: "related" },
    });
  };

  it("🔴🔒 F-653 a guest's via trail stops at the members-only grandparent", async () => {
    await seed();
    expect(await trail(url)).toEqual(["hub", "page"]);
  });

  it("🔒 F-653 a member's via trail reaches it (control)", async () => {
    await seed();
    expect(await trail(url, { cookie: memberCookie })).toEqual(["vault", "hub", "page"]);
  });
});

// ---------------------------------------------------------------------------
// The tree
// ---------------------------------------------------------------------------

describe("GET /content/{typeKey}/{slug}/breadcrumb — F-653: a members-only parent in the entry tree", () => {
  const url = (slug: string) => `/content/docs/${slug}/breadcrumb`;
  const seed = async () =>
    treeChain((await treeType("docs")).id, [
      ["root"],
      ["vault", { data: GATED }],
      ["section"],
      ["leaf"],
    ]);

  it("🔴🔒 F-653 a guest's trail keeps the nodes below the hidden parent and drops it and above", async () => {
    await seed();
    expect(await trail(url("vault"))).toBe(404);
    expect(await trail(url("leaf"))).toEqual(["section", "leaf"]);
  });

  it("🔒 F-653 a member reads the whole tree trail (control)", async () => {
    await seed();
    expect(await trail(url("leaf"), { cookie: memberCookie })).toEqual([
      "root",
      "vault",
      "section",
      "leaf",
    ]);
  });
});

// ---------------------------------------------------------------------------
// The composed page carries the same trail
// ---------------------------------------------------------------------------

describe("GET /content/{typeKey}/{slug}/page — F-653: the breadcrumbs it carries pass the same gate", () => {
  // The composed page is cached in Redis, which the database reset does not
  // clear: a type key of its own per test keeps an earlier run's page out.
  let typeKey: string;
  let url: string;
  beforeEach(() => {
    typeKey = `guide-${uid()}`;
    url = `/content/${typeKey}/page/page`;
  });
  const seed = async () =>
    referenceChain((await climbingType(typeKey)).id, [
      ["home"],
      ["vault", { data: GATED }],
      ["page"],
    ]);

  it("🔴🔒 F-653 a guest's page has no members-only parent in its breadcrumbs", async () => {
    await seed();
    expect(await pageTrail(url)).toEqual(["page"]);
  });

  it("🔒 F-653 a member's page has it, and the guest's cached page does not serve the member (control)", async () => {
    await seed();
    expect(await pageTrail(url)).toEqual(["page"]);
    expect(await pageTrail(url, { cookie: memberCookie })).toEqual(["home", "vault", "page"]);
    expect(await pageTrail(url), "the member's page is not served back to a guest").toEqual([
      "page",
    ]);
  });
});
