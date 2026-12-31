import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";

/**
 * The public menu reads (T30.13) — the one call a storefront makes before it can
 * render anything at all.
 *
 * ## Why the fixtures mint a fresh slug every time
 *
 * 🔴 An assembled menu is cached in Redis by SLUG, and `resetDatabase` does not
 * flush that cache — its list covers currency, feature flags, sale rules, locale
 * and translations, not this one. A file that reused `header` would answer the
 * second test from the first test's tree, against rows that no longer exist. It
 * is also why nothing here asserts a change made with `prisma` directly: only
 * the admin write path busts the cache, and `test/integration/menu-cache.test.ts`
 * owns that pair (a write invalidates, and the ETag moves with it).
 *
 * ## What this file tests that the integration suite does not
 *
 * The two endpoints as a CONTRACT: which fields reach the client at every depth,
 * what the collection route does with a list it cannot bound, and the difference
 * between the two routes' cache behaviour.
 */

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { expectError, expectNoPii, expectValidationError } =
  await import("../../helpers/contract.js");

let app: FastifyInstance;
let addresses = 0;
let currentIp = "10.32.0.1";
const ip = () => `10.32.${Math.floor(++addresses / 250)}.${(addresses % 250) + 1}`;
const uid = () => Math.random().toString(36).slice(2, 10);

const get = (url: string, headers: Record<string, string> = {}) =>
  app.inject({ method: "GET", url, remoteAddress: currentIp, headers });

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  currentIp = ip();
});

interface Item {
  label: string;
  href?: string;
  sortOrder?: number;
  isActive?: boolean;
  parentId?: string;
  iconSlug?: string;
  iconAssetId?: string;
  config?: Record<string, unknown>;
}

async function makeMenu(
  opts: {
    slug?: string;
    name?: string;
    layout?: "STANDARD" | "MEGA" | "MULTI_COLUMN";
    isActive?: boolean;
    location?: string;
  } = {},
) {
  return prisma.menu.create({
    data: {
      slug: opts.slug ?? `menu-${uid()}`,
      name: opts.name ?? "Header",
      layout: opts.layout ?? "STANDARD",
      isActive: opts.isActive ?? true,
      location: opts.location ?? null,
    },
  });
}

async function addItem(menuId: string, item: Item) {
  return prisma.menuItem.create({
    data: {
      menuId,
      label: item.label,
      linkType: "INTERNAL",
      href: item.href ?? "/",
      sortOrder: item.sortOrder ?? 0,
      isActive: item.isActive ?? true,
      parentId: item.parentId ?? null,
      iconSlug: item.iconSlug ?? null,
      iconAssetId: item.iconAssetId ?? null,
      config: (item.config ?? {}) as never,
    },
  });
}

/** header: two roots in reverse creation order, one with two children and one disabled branch. */
async function seedHeader() {
  const menu = await makeMenu({ name: "Header", location: "header" });
  const products = await addItem(menu.id, { label: "Products", href: "/products", sortOrder: 1 });
  await addItem(menu.id, { label: "About", href: "/about", sortOrder: 0 });
  await addItem(menu.id, { label: "Bags", href: "/bags", sortOrder: 1, parentId: products.id });
  await addItem(menu.id, { label: "Shoes", href: "/shoes", sortOrder: 0, parentId: products.id });
  const retired = await addItem(menu.id, {
    label: "Clearance",
    href: "/clearance",
    sortOrder: 2,
    isActive: false,
  });
  // A live child of a disabled parent — the case a naive `isActive` filter
  // promotes to a root instead of hiding.
  await addItem(menu.id, { label: "Last chance", href: "/last", parentId: retired.id });
  return menu;
}

interface PublicItem {
  label: string;
  href: string | null;
  icon: { slug?: string; url?: string } | null;
  children: PublicItem[];
}

describe("GET /menus/{slug} — one assembled tree", () => {
  it("S1 happy — active items only, ordered by sortOrder at every depth", async () => {
    const menu = await seedHeader();
    const res = await get(`/menus/${menu.slug}`);
    expect(res.statusCode).toBe(200);
    const body = res.json() as { slug: string; layout: string; items: PublicItem[] };

    expect(body.slug).toBe(menu.slug);
    expect(body.layout).toBe("STANDARD");
    expect(
      body.items.map((i) => i.label),
      "the roots come back in sortOrder, not in creation order",
    ).toEqual(["About", "Products"]);
    expect(body.items[1]!.children.map((c) => c.label)).toEqual(["Shoes", "Bags"]);
  });

  it("🔴 S2 — a disabled item takes its whole subtree with it", async () => {
    // The child is ACTIVE and its parent is not. A filter that dropped only the
    // disabled row would leave "Last chance" as a root — a link an operator
    // believed they had retired, back at the top level of the navigation.
    const menu = await seedHeader();
    const body = (await get(`/menus/${menu.slug}`)).json() as { items: PublicItem[] };
    const labels = JSON.stringify(body.items);
    expect(labels).not.toContain("Clearance");
    expect(labels, "a live child of a retired parent must not be promoted").not.toContain(
      "Last chance",
    );
  });

  it("S3 happy — a second menu with a different layout answers on its own slug", async () => {
    const footer = await makeMenu({ name: "Footer", layout: "MULTI_COLUMN", location: "footer" });
    await addItem(footer.id, { label: "Privacy", href: "/privacy" });
    const res = await get(`/menus/${footer.slug}`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      slug: footer.slug,
      name: "Footer",
      layout: "MULTI_COLUMN",
      location: "footer",
    });
  });

  it("S4 — an icon is either a proxied media URL or a package slug, never a raw asset id", async () => {
    const menu = await makeMenu();
    const icon = await prisma.asset.create({
      data: {
        kind: "IMAGE",
        storageKey: `media/${uid()}.png`,
        mimeType: "image/png",
        sizeBytes: 12,
        originalName: "cart.png",
        checksum: uid().padEnd(64, "0"),
        width: 900,
        height: 300,
        variants: { thumb: { key: "media/x/thumb.webp", url: "", width: 200, height: 67 } },
      },
    });
    await addItem(menu.id, { label: "Home", iconSlug: "house", sortOrder: 0 });
    await addItem(menu.id, { label: "Cart", iconAssetId: icon.id, sortOrder: 1 });
    await addItem(menu.id, { label: "Plain", sortOrder: 2 });

    const items = (await get(`/menus/${menu.slug}`)).json().items as PublicItem[];
    expect(items[0]!.icon).toEqual({ slug: "house" });
    expect(items[1]!.icon).toEqual({
      url: expect.stringContaining(`/media/${icon.id}`),
      width: 900,
      height: 300,
      variants: {
        thumb: {
          url: expect.stringContaining(`/media/${icon.id}/thumb/cart.webp?v=`),
          width: 200,
          height: 67,
        },
      },
    });
    expect(
      JSON.stringify(items[1]),
      "the id reaches the client only inside the proxied URL, never as a field",
    ).not.toContain('"iconAssetId"');
    expect(items[2]!.icon).toBeNull();
  });

  it("🔴 S5 pii — an item is exactly its public fields at EVERY depth, held by the mapper AND the schema", async () => {
    // Worth its own test because the two layers used not to cover the same
    // ground. `publicMenuItemSchema` typed the FIRST level and declared
    // `children` as `items: { type: "object", additionalProperties: true }`, so
    // Fastify stripped nothing below the root, and the mapper (`toPublicNode`)
    // was the only thing keeping `id`, `isActive`, `sortOrder` and `iconAssetId`
    // out of a nested node. Since #1096 the node is the `PublicMenuItem`
    // component and its `children` refer to it, so both hold at every depth —
    // and this assertion no longer depends on the mapper alone being right.
    const menu = await seedHeader();
    const body = (await get(`/menus/${menu.slug}`)).json() as { items: PublicItem[] };

    const seen: string[][] = [];
    const walk = (items: PublicItem[]) => {
      for (const item of items) {
        seen.push(Object.keys(item).sort());
        walk(item.children);
      }
    };
    walk(body.items);
    expect(seen.length, "the fixture must reach depth 2 or this proves nothing").toBeGreaterThan(2);
    for (const keys of seen) {
      expect(keys).toEqual([
        "children",
        "config",
        "href",
        "icon",
        "label",
        "linkType",
        "rel",
        "target",
      ]);
    }
    expectNoPii(body);
  });

  it("S6 — the tree revalidates and is shared-cacheable", async () => {
    const menu = await seedHeader();
    const first = await get(`/menus/${menu.slug}`);
    const etag = String(first.headers.etag);
    expect(etag).toMatch(/^"[0-9a-f]{32}"$/);
    expect(first.headers["cache-control"]).toBe("public, max-age=300");

    const revalidated = await get(`/menus/${menu.slug}`, { "if-none-match": etag });
    expect(revalidated.statusCode).toBe(304);
    expect(revalidated.rawPayload.length).toBe(0);

    // A different menu is a different representation.
    const other = await makeMenu();
    await addItem(other.id, { label: "Only" });
    expect(String((await get(`/menus/${other.slug}`)).headers.etag)).not.toBe(etag);
  });

  it("S7 notfound — an unknown slug and an INACTIVE menu are the same 404", async () => {
    const hidden = await makeMenu({ isActive: false });
    await addItem(hidden.id, { label: "Secret", href: "/secret" });

    const unknown = await get(`/menus/${uid()}`);
    const inactive = await get(`/menus/${hidden.slug}`);
    expectError(unknown, 404, "NOT_FOUND");
    expectError(inactive, 404, "NOT_FOUND");
    expect(
      inactive.json(),
      "an inactive menu must not be distinguishable from one that never existed",
    ).toEqual(unknown.json());
    expect(inactive.body).not.toContain("Secret");
  });

  it("S8 — the single read declares no query contract, so a stray parameter is ignored", async () => {
    // Asserted because it differs from the collection route one describe down,
    // which refuses the same parameter. The route registers `params` and no
    // `querystring`, and Fastify validates only what a route declares.
    const menu = await seedHeader();
    const res = await get(`/menus/${menu.slug}?utm_source=newsletter`);
    expect(res.statusCode).toBe(200);
  });
});

describe("GET /menus/ — the storefront's whole navigation in one call", () => {
  it("S1 happy — two slugs come back keyed, and a third that does not exist is omitted", async () => {
    const header = await seedHeader();
    const footer = await makeMenu({ name: "Footer", layout: "MULTI_COLUMN" });
    await addItem(footer.id, { label: "Privacy", href: "/privacy" });

    const res = await get(`/menus/?slugs=${header.slug},${footer.slug},no-such-menu`);
    expect(res.statusCode).toBe(200);
    const body = res.json() as Record<string, { slug: string }>;
    expect(Object.keys(body).sort()).toEqual([header.slug, footer.slug].sort());
    expect(
      body[header.slug]!.slug,
      "a missing slug is omitted rather than turning the whole call into a 404",
    ).toBe(header.slug);
  });

  it("S2 happy — repeated and blank entries are collapsed before anything is looked up", async () => {
    const header = await seedHeader();
    const res = await get(`/menus/?slugs=${header.slug},,${header.slug},  ,${header.slug}`);
    expect(res.statusCode).toBe(200);
    expect(Object.keys(res.json())).toEqual([header.slug]);
  });

  it("S3 list — the empty set is an empty object, and so is the bare collection URL", async () => {
    await seedHeader();
    expect((await get("/menus/?slugs=ghost-a,ghost-b")).json()).toEqual({});
    // 🔴 `"".split(",")` is `[""]`, which filters to nothing — so the bare
    // collection URL is NOT "every menu". Recorded because the URL reads as if
    // it should be, and #938 carries it.
    const bare = await get("/menus/");
    expect(bare.statusCode).toBe(200);
    expect(bare.json()).toEqual({});
  });

  it("🔴 S4 — the list is capped, and the refusal happens before any lookup (#938)", async () => {
    // 🔴 REWRITTEN, not un-skipped. This test asserted the ABSENCE of a bound —
    // "1,200 slugs are accepted and every one is resolved" — which was the right
    // thing to record and goes green by the fix not existing.
    //
    // It is not a timing assertion, and the replacement keeps that property: how
    // long a fan-out takes depends on the machine, and a test that passed or
    // failed on that would be measuring the runner. What is asserted is the
    // status, the maximum in the message, and that NOTHING was looked up.
    const header = await seedHeader();

    // 🔴 ELEVEN short slugs, not the twelve hundred this test used to send. A
    // list that long is now refused by the SCHEMA's `maxLength` first, with
    // `REQUEST_VALIDATION` — so the old fixture would have measured the
    // character bound while claiming to measure the count. The two guards
    // overlap and the cheaper one wins; S4c below is the one that exercises it.
    const eleven = Array.from({ length: 11 }, (_, i) => `absent-${i}`).join(",");
    const res = await get(`/menus/?slugs=${eleven}`);
    expectError(res, 400, "BAD_REQUEST");
    expect(String(res.json().error.message), "the refusal names the maximum").toContain("10");
    // That it refuses BEFORE any lookup is asserted where it can be measured:
    // `test/integration/menu-slug-cap.test.ts` doubles the cache and the
    // repository and counts the calls. A status code cannot tell a cap that
    // runs first from one that runs after the work.

    // Ten is not over, and the tenth is a real menu — so the boundary is
    // exercised from both sides rather than asserted once.
    const ten = [...Array.from({ length: 9 }, (_, i) => `absent-${i}`), header.slug].join(",");
    const atCap = await get(`/menus/?slugs=${ten}`);
    expect(atCap.statusCode, atCap.body.slice(0, 200)).toBe(200);
    expect(Object.keys(atCap.json())).toEqual([header.slug]);
  });

  it("🔴 S4b — the cap counts DISTINCT slugs, so a repeated one is not a request for many", async () => {
    // The de-duplication runs first, which is what makes the cap a bound on the
    // WORK rather than on the string. Twenty copies of one slug is one lookup.
    const header = await seedHeader();
    const repeated = Array.from({ length: 20 }, () => header.slug).join(",");
    const res = await get(`/menus/?slugs=${repeated}`);
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(Object.keys(res.json())).toEqual([header.slug]);
  });

  it("🔴 S4c — and the character bound refuses a megabyte of commas before any of that", async () => {
    // The other half, and it is not the same half: `maxLength` bounds what the
    // PARSER handles before any code of ours runs, and the count bounds what the
    // handler does. A megabyte of commas passes a count check having already
    // been parsed; ten one-character slugs pass a length check having done ten
    // lookups.
    await seedHeader();
    // The list the count check never sees: twelve hundred slugs is eleven
    // thousand characters, and `maxLength` is 1 210.
    const many = Array.from({ length: 1200 }, (_, i) => `absent-${i}`).join(",");
    expectValidationError(await get(`/menus/?slugs=${many}`), "slugs");
    expectValidationError(await get(`/menus/?slugs=${",".repeat(5000)}`), "slugs");
  });

  it("S5 validation — an unknown query field is refused by name", async () => {
    await seedHeader();
    expectValidationError(await get("/menus/?nope=1"), "nope");
  });

  it("S6 — an inactive menu is absent from the keyed payload, not present and empty", async () => {
    const header = await seedHeader();
    const hidden = await makeMenu({ isActive: false });
    await addItem(hidden.id, { label: "Secret", href: "/secret" });

    const res = await get(`/menus/?slugs=${header.slug},${hidden.slug}`);
    expect(Object.keys(res.json())).toEqual([header.slug]);
    expect(res.body).not.toContain("Secret");
  });

  it("🔴 S7 — the collection now revalidates too, like its single-menu sibling (#938)", async () => {
    // 🔴 REWRITTEN. This asserted `etag` was UNDEFINED — the defect, recorded so
    // it was reproducible from the repository — on the call a storefront makes
    // on every page render, while its single-menu sibling could already answer a
    // 304. Asserting the absence of the fix goes green by the fix not existing.
    const header = await seedHeader();
    const res = await get(`/menus/?slugs=${header.slug}`);
    expect(res.headers["cache-control"]).toBe("public, max-age=300");
    expect(res.headers.etag, "the validator the sibling always had").toBeTruthy();
    expect(res.headers["set-cookie"]).toBeUndefined();

    // And it is a real validator, not a header: the same request with it comes
    // back 304 with no body, and a different set of menus gets a different one.
    const revalidated = await app.inject({
      method: "GET",
      url: `/menus/?slugs=${header.slug}`,
      headers: { "if-none-match": String(res.headers.etag) },
    });
    expect(revalidated.statusCode).toBe(304);
    expect(revalidated.body).toBe("");

    const other = await get("/menus/?slugs=ghost");
    expect(other.headers.etag).not.toBe(res.headers.etag);
  });
});
