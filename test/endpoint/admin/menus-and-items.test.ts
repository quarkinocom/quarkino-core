import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Navigation: menu CRUD, nested items with icons and ordering, and the cached
 * public read they feed (M30 T30.38, issue #607).
 *
 * Three things shape this file.
 *
 * **The cache has to be hot before the write.** Every invalidation scenario
 * reads `GET /menus/{slug}` FIRST, to populate `menu:v2:<slug>`, and only then
 * makes the admin write. Without that warming read the assertion afterwards
 * passes against a `bustMenu` that never ran, because a cold cache produces the
 * right answer for the wrong reason. That is the whole trick of testing an
 * invalidation and it is easy to leave out.
 *
 * **The feature gate runs ahead of authentication.** `featureGated` hooks the
 * wrapping scope, so a disabled feature answers 404 to a guest and to a
 * super-admin alike rather than 401-then-404. Asserted, because the natural
 * implementation gets it backwards and the 401 would tell a guest the endpoint
 * exists.
 *
 * **Two defects, both skipped with a link.**
 *   · #936 — a menu item is created with NO position (`sortOrder` defaults to
 *     0), so siblings tie from the moment they exist, and the reorder that
 *     exists to fix that guards membership without completeness. The fourth
 *     surface in this repository with that shape.
 *   · #935 — deleting an asset a menu item uses as its icon is not refused, and
 *     leaves the cached public menu serving the dead URL for up to an hour;
 *     meanwhile the orphan report DOES count that icon as a use.
 *
 * Owned elsewhere and referenced rather than repeated:
 *   · test/integration/admin-menus.test.ts — the T12.2 CRUD walk, duplicate and
 *     malformed slugs, and the audit rows;
 *   · test/integration/admin-menu-items.test.ts — link shape per type, the icon
 *     rules and the over-depth refusal;
 *   · test/integration/admin-menu-reorder.test.ts — the foreign-parent 400 and
 *     reparent depth;
 *   · test/integration/menu-icon-svg.test.ts — SVG sanitisation, the strict CSP
 *     and the XXE refusal;
 *   · test/integration/menu-cache.test.ts — ETag and 304 on the public read.
 */
vi.mock("../../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../../helpers/queue-mocks.js");
  return makeQueueMocks();
});
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

// One scenario deletes an ASSET a menu item points at (#935), so the storage
// driver is faked here too. BOTH accessors are replaced: `storageForTarget(null)`
// calls the module's own `getMediaStorage` binding, which a module mock does not
// intercept, so overriding one of them stubs nothing and the route reaches the
// real driver.
const objects = vi.hoisted(() => new Map<string, Buffer>());
vi.mock("../../../src/lib/storage/s3-storage.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { createHash } = await import("node:crypto");
  const fake = {
    put: async ({ body, key }: { body: Buffer; key?: string }) => {
      const at = key ?? `media/${createHash("sha256").update(body).digest("hex")}`;
      objects.set(at, body);
      return at;
    },
    putStream: async ({ key }: { key: string }) => key,
    getObject: async (key: string) => {
      const bytes = objects.get(key);
      if (!bytes) {
        const error = new Error("NoSuchKey");
        error.name = "NoSuchKey";
        throw error;
      }
      const { Readable } = await import("node:stream");
      return { body: Readable.from(bytes), contentLength: bytes.length };
    },
    delete: async (key: string) => {
      objects.delete(key);
    },
    publicUrl: (key: string) => `https://bucket.test/${key}`,
    headObject: async (key: string) =>
      objects.has(key) ? { contentLength: objects.get(key)!.length } : null,
    createUploadGrant: () =>
      Promise.reject(new Error("createUploadGrant is not part of this path")),
  };
  return { ...actual, getMediaStorage: () => fake, storageForTarget: () => fake };
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability } = await import("../../helpers/actors.js");
const { anAssetIn } = await import("../../helpers/assets.js");
const { ROOT_ORGANIZATION_ID: INSTANCE } =
  await import("../../../src/services/organization/constants.js");
const { expectError, expectValidationError, expectFieldValidationError, expectNoPii } =
  await import("../../helpers/contract.js");
const { expectPersisted, expectGone, expectRowCount } = await import("../../helpers/round-trip.js");
const { enMenu } = await import("../../../src/modules/content/messages/en/menu.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  objects.clear();
});

const unique = () => Math.random().toString(36).slice(2, 10);
const MISSING = "cmzzzzzzzzzzzzzzzzzzzzzzz";
const GARBAGE = { cookie: "access_token=not-a-real-token" };

type Headers = Record<string, string | undefined>;
type Row = Record<string, unknown>;

const get = (headers: Headers, url: string) => app.inject({ method: "GET", url, headers });
const post = (headers: Headers, url: string, payload: Row = {}) =>
  app.inject({ method: "POST", url, headers, payload });
const patch = (headers: Headers, url: string, payload: Row = {}) =>
  app.inject({ method: "PATCH", url, headers, payload });
const del = (headers: Headers, url: string) => app.inject({ method: "DELETE", url, headers });

/** An admin whose capability set cannot reach navigation at all. */
async function otherAdmin(): Promise<Headers> {
  const admin = await asAdminWithCapability(app, ["content:manage"]);
  return { cookie: admin.cookie };
}

interface Menu {
  id: string;
  slug: string;
  H: Headers;
}

async function makeMenu(H: Headers, payload: Row = {}): Promise<Menu> {
  const slug = (payload.slug as string) ?? `nav-${unique()}`;
  const res = await post(H, "/admin/menus", { slug, name: "Main navigation", ...payload });
  expect(res.statusCode, `menu create failed: ${res.body.slice(0, 200)}`).toBe(201);
  return { id: res.json().menu.id as string, slug, H };
}

const itemsUrl = (m: Menu) => `/admin/menus/${m.id}/items`;

async function makeItem(m: Menu, payload: Row = {}): Promise<Row & { id: string }> {
  const res = await post(m.H, itemsUrl(m), {
    label: `Link ${unique()}`,
    linkType: "INTERNAL",
    href: `/p-${unique()}`,
    ...payload,
  });
  expect(res.statusCode, `item create failed: ${res.body.slice(0, 200)}`).toBe(201);
  return res.json().item;
}

/** The public read. Also the thing that WARMS the cache — see the file header. */
const publicMenu = (slug: string) => app.inject({ method: "GET", url: `/menus/${slug}` });

interface PublicItem {
  label: string;
  href: string | null;
  icon: { url: string } | null;
  children: PublicItem[];
}

/** Every label in the public tree, depth-first, so nesting is visible in one value. */
function labelsOf(items: PublicItem[]): string[] {
  return items.flatMap((i) => [i.label, ...labelsOf(i.children)]);
}

/** Toggle a feature through the admin surface, which busts the state cache. */
async function setMenusFeature(H: Headers, enabled: boolean) {
  const res = await patch(H, "/admin/features/menus", { enabled });
  expect(res.statusCode, `feature toggle failed: ${res.body.slice(0, 200)}`).toBeLessThan(300);
}

const positions = (menuId: string) =>
  prisma.menuItem
    .findMany({
      where: { menuId },
      orderBy: { sortOrder: "asc" },
      select: { id: true, sortOrder: true },
    })
    .then((rows) => rows.map((r) => [r.id, r.sortOrder] as [string, number]));

// ---------------------------------------------------------------------------

describe("POST /admin/menus/ — a navigation container", () => {
  it("S1/S2/S3 stores what it was given, and the slug is unique", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };

    const first = await makeMenu(H, { name: "Header" });
    await expectPersisted(
      "menu",
      { id: first.id },
      { slug: first.slug, name: "Header", isActive: true },
    );

    const retired = await makeMenu(H, { name: "Old", location: "footer", isActive: false });
    await expectPersisted(
      "menu",
      { id: retired.id },
      { name: "Old", location: "footer", isActive: false },
    );
    // An inactive menu is invisible publicly and present in the admin list.
    expectError(await publicMenu(retired.slug), 404);

    const dup = await post(H, "/admin/menus", { slug: first.slug, name: "Clash" });
    expectError(dup, 409, "CONFLICT");
    await expectRowCount("menu", { slug: first.slug }, 1);
  });

  it("S4 refuses a malformed slug, a missing name and an undeclared property", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const before = await prisma.menu.count();

    expectValidationError(await post(H, "/admin/menus", { slug: "Not A Slug", name: "X" }), "slug");
    expectValidationError(await post(H, "/admin/menus", { slug: `s-${unique()}` }), "name");
    expectValidationError(
      await post(H, "/admin/menus", { slug: `s-${unique()}`, name: "X", nope: 1 }),
      "nope",
    );
    await expectRowCount("menu", {}, before);
  });

  it("S5 🔴 the feature gate answers 404 ahead of auth — to a guest and to an admin alike", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const menu = await makeMenu(H);

    await setMenusFeature(H, false);
    try {
      // A guest gets 404, NOT 401. The gate hooks the wrapping scope, so a
      // disabled feature reveals nothing to anyone — including that it exists.
      expectError(await post({}, "/admin/menus", { slug: `s-${unique()}`, name: "X" }), 404);
      expectError(await post(H, "/admin/menus", { slug: `s-${unique()}`, name: "X" }), 404);
      expectError(await get(H, "/admin/menus"), 404);
      expectError(await get(H, `/admin/menus/${menu.id}`), 404);
      expectError(await patch(H, `/admin/menus/${menu.id}`, { name: "X" }), 404);
      expectError(await del(H, `/admin/menus/${menu.id}`), 404);
      expectError(await publicMenu(menu.slug), 404);
      await expectPersisted("menu", { id: menu.id }, { slug: menu.slug });
    } finally {
      await setMenusFeature(H, true);
    }
    expect((await get(H, "/admin/menus")).statusCode, "the gate reopens").toBe(200);
  });

  it("S6/S7/S8 is closed to everyone but a menus admin, and leaks nothing", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const body = { slug: `s-${unique()}`, name: "X" };

    expectError(await post({}, "/admin/menus", body), 401);
    expectError(await post(GARBAGE, "/admin/menus", body), 401);
    expectError(await post(await otherAdmin(), "/admin/menus", body), 403);
    await expectRowCount("menu", { slug: body.slug }, 0);

    expectNoPii((await post(H, "/admin/menus", body)).json());
  });
});

describe("GET /admin/menus/ — the containers, without their trees", () => {
  it("S1/S2/S3/S4 lists and pages, and never assembles a tree", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };

    const empty = await get(H, "/admin/menus");
    expect(empty.statusCode).toBe(200);
    expect(empty.json()).toMatchObject({ menus: [], total: 0 });

    const first = await makeMenu(H, { name: "Header" });
    await makeItem(first);
    await makeMenu(H, { name: "Footer" });
    await makeMenu(H, { name: "Retired", isActive: false });

    const all = await get(H, "/admin/menus");
    expect(all.json().total).toBe(3);
    const row = all.json().menus.find((m: { id: string }) => m.id === first.id);
    // The tree is the detail read's job. A list that assembled every menu's
    // items would be an N+1 on a screen that shows names.
    expect(row.items, "a summary must not carry the item tree").toBeUndefined();
    expect(all.json().menus.map((m: { name: string }) => m.name)).toContain("Retired");

    const page2 = await get(H, "/admin/menus?page=2&pageSize=2");
    expect(page2.json().menus).toHaveLength(1);
    expect(page2.json().total).toBe(3);
  });

  it("🔴 S9 keeps the menus that are on, or off, in the rows and in the total (#222)", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const on = await makeMenu(H, { name: "Header" });
    const off = await makeMenu(H, { name: "Retired", isActive: false });
    for (const [value, id] of [
      ["true", on.id],
      ["false", off.id],
    ]) {
      const body = (await get(H, `/admin/menus?isActive=${value}`)).json();
      expect(body.menus.map((menu: { id: string }) => menu.id)).toEqual([id]);
      expect(body.total).toBe(1);
    }
  });

  it("S5/S6/S7/S8 is gated, closed, and leaks nothing", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    await makeMenu(H);

    expectNoPii((await get(H, "/admin/menus")).json());
    expectError(await get({}, "/admin/menus"), 401);
    expectError(await get(GARBAGE, "/admin/menus"), 401);
    expectError(await get(await otherAdmin(), "/admin/menus"), 403);
  });
});

describe("GET /admin/menus/{id} — the assembled tree, disabled items included", () => {
  it("S1/S2/S3 nests the children, and shows what the public read omits", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const menu = await makeMenu(H);

    expect((await get(H, `/admin/menus/${menu.id}`)).json().menu.items).toEqual([]);

    const parent = await makeItem(menu, { label: "Products", linkType: "NONE", href: null });
    const child = await makeItem(menu, { label: "Shoes", parentId: parent.id });
    const other = await makeItem(menu, { label: "About" });

    const tree = (await get(H, `/admin/menus/${menu.id}`)).json().menu.items;
    const products = tree.find((i: { id: string }) => i.id === parent.id);
    expect(products.children.map((c: { id: string }) => c.id)).toEqual([child.id]);
    expect(tree.map((i: { id: string }) => i.id)).toContain(other.id);

    // Disabling hides the item AND its subtree publicly, and hides neither here
    // — an editing surface that hid them would make them unrecoverable.
    expect((await patch(H, `${itemsUrl(menu)}/${parent.id}`, { isActive: false })).statusCode).toBe(
      200,
    );
    const adminAfter = (await get(H, `/admin/menus/${menu.id}`)).json().menu.items;
    const stillThere = adminAfter.find((i: { id: string }) => i.id === parent.id);
    expect(stillThere.children.map((c: { id: string }) => c.id)).toEqual([child.id]);

    const pub = (await publicMenu(menu.slug)).json().items as PublicItem[];
    expect(labelsOf(pub)).toEqual(["About"]);
  });

  it("S4/S5/S6/S7/S8 404s an unknown id, is gated, closed, and leaks nothing", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const menu = await makeMenu(H);

    expectError(await get(H, `/admin/menus/${MISSING}`), 404);
    expectNoPii((await get(H, `/admin/menus/${menu.id}`)).json());
    expectError(await get({}, `/admin/menus/${menu.id}`), 401);
    expectError(await get(GARBAGE, `/admin/menus/${menu.id}`), 401);
    expectError(await get(await otherAdmin(), `/admin/menus/${menu.id}`), 403);
  });
});

describe("PATCH /admin/menus/{id} — renaming, re-slugging and retiring", () => {
  it("S1/S2/S3 writes only what it was sent; the slug is immutable and the cache follows a label change", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const menu = await makeMenu(H, { name: "Header" });
    await makeItem(menu, { label: "About" });

    expect((await patch(H, `/admin/menus/${menu.id}`, { name: "Primary" })).statusCode).toBe(200);
    await expectPersisted(
      "menu",
      { id: menu.id },
      { name: "Primary", slug: menu.slug, isActive: true },
    );

    expect((await patch(H, `/admin/menus/${menu.id}`, { location: "footer" })).statusCode).toBe(
      200,
    );
    await expectPersisted("menu", { id: menu.id }, { name: "Primary", location: "footer" });

    // The slug is not a declared property of the update body: it is the key the
    // frontend fetches by AND the key the public cache is stored under, so
    // making it immutable removes the whole class of drift between them rather
    // than handling it.
    expectValidationError(
      await patch(H, `/admin/menus/${menu.id}`, { slug: `nav-${unique()}` }),
      "slug",
    );
    await expectPersisted("menu", { id: menu.id }, { slug: menu.slug });

    // 🔴 Warm the cache first, then change something the public tree shows.
    // Against a cold cache the assertion below passes without any bust at all.
    const warm = await publicMenu(menu.slug);
    expect(warm.statusCode).toBe(200);
    expect(labelsOf(warm.json().items as PublicItem[])).toEqual(["About"]);
    const item = (await get(H, `/admin/menus/${menu.id}`)).json().menu.items[0];
    expect((await patch(H, `${itemsUrl(menu)}/${item.id}`, { label: "Company" })).statusCode).toBe(
      200,
    );
    const after = await publicMenu(menu.slug);
    expect(labelsOf(after.json().items as PublicItem[])).toEqual(["Company"]);
  });

  it("S4 retires reversibly — the public read stops and starts, the items survive", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const menu = await makeMenu(H);
    const item = await makeItem(menu, { label: "About" });
    expect((await publicMenu(menu.slug)).statusCode).toBe(200);

    expect((await patch(H, `/admin/menus/${menu.id}`, { isActive: false })).statusCode).toBe(200);
    expectError(await publicMenu(menu.slug), 404);
    await expectPersisted("menuItem", { id: item.id }, { label: "About" });

    expect((await patch(H, `/admin/menus/${menu.id}`, { isActive: true })).statusCode).toBe(200);
    const back = await publicMenu(menu.slug);
    expect(back.statusCode).toBe(200);
    expect(labelsOf(back.json().items as PublicItem[])).toEqual(["About"]);
  });

  it("S5/S6/S8/S9 refuses an empty name and an undeclared property, 404s nothing, and is closed", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const second = await makeMenu(H, { name: "Footer" });

    expectValidationError(await patch(H, `/admin/menus/${second.id}`, { name: "" }), "name");
    expectValidationError(await patch(H, `/admin/menus/${second.id}`, { nope: 1 }), "nope");
    await expectPersisted("menu", { id: second.id }, { slug: second.slug, name: "Footer" });

    expectError(await patch(H, `/admin/menus/${MISSING}`, { name: "X" }), 404);
    expectError(await patch({}, `/admin/menus/${second.id}`, { name: "X" }), 401);
    expectError(await patch(GARBAGE, `/admin/menus/${second.id}`, { name: "X" }), 401);
    expectError(await patch(await otherAdmin(), `/admin/menus/${second.id}`, { name: "X" }), 403);
    await expectPersisted("menu", { id: second.id }, { name: "Footer" });
  });
});

describe("DELETE /admin/menus/{id} — the cascade, and the cached copy", () => {
  it("S1/S2/S3 🔴 AC4 — takes every item at every depth, and the public read stops immediately", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const menu = await makeMenu(H);
    const parent = await makeItem(menu, { label: "Products", linkType: "NONE", href: null });
    const child = await makeItem(menu, { label: "Shoes", parentId: parent.id });
    const grandchild = await makeItem(menu, { label: "Boots", parentId: child.id });
    const survivor = await makeMenu(H, { name: "Footer" });
    const survivorItem = await makeItem(survivor, { label: "Legal" });

    // 🔴 Warm BOTH caches first. Against a cold cache the 404 below happens for
    // the wrong reason and a `bustMenu` that never ran would pass.
    expect((await publicMenu(menu.slug)).statusCode).toBe(200);
    expect((await publicMenu(survivor.slug)).statusCode).toBe(200);

    expect((await del(H, `/admin/menus/${menu.id}`)).statusCode).toBe(204);

    await expectGone("menu", { id: menu.id });
    for (const id of [parent.id, child.id, grandchild.id]) await expectGone("menuItem", { id });
    await expectRowCount("menuItem", { menuId: menu.id }, 0);

    expectError(await publicMenu(menu.slug), 404);

    // The neighbour's row and its cached copy both survive.
    await expectPersisted("menuItem", { id: survivorItem.id }, { label: "Legal" });
    const still = await publicMenu(survivor.slug);
    expect(still.statusCode).toBe(200);
    expect(labelsOf(still.json().items as PublicItem[])).toEqual(["Legal"]);
  });

  it("S4/S6/S7 404s a second delete and an unknown id, and is closed", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const menu = await makeMenu(H);

    expectError(await del({}, `/admin/menus/${menu.id}`), 401);
    expectError(await del(GARBAGE, `/admin/menus/${menu.id}`), 401);
    expectError(await del(await otherAdmin(), `/admin/menus/${menu.id}`), 403);
    await expectPersisted("menu", { id: menu.id }, { slug: menu.slug });

    expect((await del(H, `/admin/menus/${menu.id}`)).statusCode).toBe(204);
    expectError(await del(H, `/admin/menus/${menu.id}`), 404);
    expectError(await del(H, `/admin/menus/${MISSING}`), 404);
  });
});

const SVG_BYTES = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/></svg>',
);

/** Upload an SVG through the media library and hand back its asset id. */
async function anIcon(H: Headers): Promise<string> {
  const boundary = "----qc" + Math.random().toString(16).slice(2);
  const res = await app.inject({
    method: "POST",
    url: "/admin/media",
    headers: { ...H, "content-type": `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="icon.svg"\r\n` +
          `Content-Type: image/svg+xml\r\n\r\n`,
      ),
      SVG_BYTES,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
  expect(res.statusCode, `icon upload failed: ${res.body.slice(0, 200)}`).toBe(201);
  return res.json().asset.id as string;
}

describe("POST /admin/menus/{id}/items — a link, a heading, or a child of one", () => {
  it("🔴 #1112 — an icon from another organisation's library is refused as a missing one is", async () => {
    // A menu is the instance's one navigation. Its icon was checked with the
    // unscoped read, so any organisation's asset passed — a company's file in
    // everybody's header, and a real id passing where a made-up one did not.
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const menu = await makeMenu(H);
    const b = await prisma.organization.create({ data: { key: `org-b-${unique()}`, name: "B" } });

    expectFieldValidationError(
      await post(H, itemsUrl(menu), {
        label: "Theirs",
        href: "/x",
        iconAssetId: await anAssetIn(b.id),
      }),
      "iconAssetId",
    );
    await expectRowCount("menuItem", { menuId: menu.id }, 0);
    const ours = await post(H, itemsUrl(menu), {
      label: "Instance",
      href: "/y",
      iconAssetId: await anAssetIn(INSTANCE),
    });
    expect([ours.statusCode, ours.body]).toEqual([201, ours.body]);
  });

  it("S1/S2 stores the item and the public tree nests it", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const menu = await makeMenu(H);

    const about = await makeItem(menu, { label: "About", href: "/about" });
    await expectPersisted(
      "menuItem",
      { id: about.id },
      {
        menuId: menu.id,
        label: "About",
        linkType: "INTERNAL",
        href: "/about",
        parentId: null,
        isActive: true,
      },
    );

    const heading = await makeItem(menu, { label: "Products", linkType: "NONE", href: null });
    const child = await makeItem(menu, { label: "Shoes", href: "/shoes", parentId: heading.id });
    await expectPersisted("menuItem", { id: child.id }, { parentId: heading.id });

    const pub = (await publicMenu(menu.slug)).json().items as PublicItem[];
    expect(labelsOf(pub).sort()).toEqual(["About", "Products", "Shoes"].sort());
    const products = pub.find((i) => i.label === "Products");
    expect(products?.children.map((c) => c.label)).toEqual(["Shoes"]);
    expect(products?.href, "a NONE heading carries no href").toBeNull();
  });

  it("S3/S4 validates the link shape and the icon choice per type", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const menu = await makeMenu(H);
    const iconId = await anIcon(H);

    // Presence, per link type — and since #939 every refusal on this endpoint
    // is ONE envelope: 422 `VALIDATION_FAILED` with `details.fields` naming the
    // field the operator typed. It used to be a 400 `BAD_REQUEST` carrying no
    // field at all, so the panel had nothing to attach half its own errors to.
    for (const [payload, field] of [
      [{ label: "No href", linkType: "INTERNAL", href: null }, "href"],
      [{ label: "Whitespace href", linkType: "EXTERNAL", href: "   " }, "href"],
      [{ label: "Heading with href", linkType: "NONE", href: "/x" }, "href"],
    ] as const) {
      expectFieldValidationError(await post(H, itemsUrl(menu), payload), field);
    }

    // One icon or the other, never both — two answers to one question would
    // leave the renderer choosing. Named on BOTH fields, because the operator
    // supplied two and marking one of them would be a guess.
    const both = expectFieldValidationError(
      await post(H, itemsUrl(menu), {
        label: "Two icons",
        href: "/x",
        iconSlug: "star",
        iconAssetId: iconId,
      }),
    );
    expect(Object.keys((both.details?.fields ?? {}) as Record<string, unknown>).sort()).toEqual([
      "iconAssetId",
      "iconSlug",
    ]);

    // An icon asset that does not exist is a NAMED reference, not the addressed
    // resource — 422 with the field, never a 404 (§6.3).
    expectFieldValidationError(
      await post(H, itemsUrl(menu), { label: "Ghost icon", href: "/x", iconAssetId: MISSING }),
      "iconAssetId",
    );
    await expectRowCount("menuItem", { menuId: menu.id }, 0);
  });

  it("S3b an href must be somewhere a browser can go, and the link TYPE says where (#939)", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const menu = await makeMenu(H);

    // The schemes that are not navigation at all. Every one of these was a 201
    // before #939, and `GET /menus/{slug}` — public and tokenless — handed them
    // to a visitor as the `href` of an anchor it also hands `target` and `rel`
    // for. That is script execution in the site's own origin, from the site's
    // own navigation bar.
    //
    // Mixed case and a tab inside the scheme are the discriminating rows: a
    // `startsWith("javascript:")` check passes the first list and fails these,
    // which is why the repair is `navigableTarget` — the validator the redirect
    // and short-link surfaces already drive an evasion corpus through — and not
    // a fourth local predicate.
    //
    // 🔴 Asserted on the MESSAGE, not on the status, and under BOTH link types.
    // Found by a sabotage: with a naive `startsWith("javascript:")` predicate,
    // every row here still answered 422 under `linkType: "INTERNAL"` — because
    // `JaVaScRiPt:alert(1)` is not a path either, so the TYPE check refused it
    // and the scenario could not tell that the scheme rule had been removed.
    // A scheme refusal and a wrong-type refusal are different facts and only
    // one of them is what this scenario is about.
    // Built from the CATALOGUE rather than from literal strings: `details.fields`
    // carries the rendered message, and hard-coding the English would make this
    // assertion fail on a wording change it has no opinion about.
    const NAVIGABILITY = new Set(
      (
        [
          "menu.href_scheme_not_allowed",
          "menu.href_malformed",
          "menu.href_not_a_path",
          "menu.href_has_userinfo",
          "menu.href_empty",
        ] as const
      ).map((key) => enMenu[key]!),
    );
    for (const href of [
      "javascript:alert(document.cookie)",
      "JaVaScRiPt:alert(1)",
      "  javascript:alert(1)",
      "ja\tvascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "file:///etc/passwd",
      "//evil.example",
      "/\\evil.example",
      "https://ourdomain.example@evil.example",
    ]) {
      for (const linkType of ["INTERNAL", "EXTERNAL"] as const) {
        const res = await post(H, itemsUrl(menu), {
          label: `Bad ${linkType} ${href.slice(0, 14)}`,
          linkType,
          href,
        });
        const envelope = expectFieldValidationError(res, "href");
        const key = (envelope.details?.fields as Record<string, string>).href ?? "";
        expect(
          NAVIGABILITY.has(key),
          `${linkType} ${JSON.stringify(href)} must be refused for where it GOES, not for its ` +
            `shape against the link type — got "${key}"`,
        ).toBe(true);
      }
    }

    // The link type decides which verdict is acceptable. An absolute foreign
    // URL under INTERNAL is not an attack — it is a lie the panel renders and
    // the sitemap believes — and a bare path under EXTERNAL is the same lie
    // the other way round.
    expectFieldValidationError(
      await post(H, itemsUrl(menu), {
        label: "Internal, absolute",
        linkType: "INTERNAL",
        href: "https://elsewhere.example/phish",
      }),
      "href",
    );
    expectFieldValidationError(
      await post(H, itemsUrl(menu), {
        label: "External, relative",
        linkType: "EXTERNAL",
        href: "/relative",
      }),
      "href",
    );

    // Nothing was written by any of the twenty-two refusals.
    await expectRowCount("menuItem", { menuId: menu.id }, 0);

    // And the shapes the feature exists for are still accepted — a corpus that
    // only proves refusals is satisfied by an endpoint nobody can use. An
    // EXTERNAL link may point anywhere: a menu item is a visible anchor the
    // visitor reads before clicking, and linking out is the whole feature.
    for (const [linkType, href] of [
      ["INTERNAL", "/about"],
      ["INTERNAL", "/"],
      ["INTERNAL", "/products?colour=black"],
      ["INTERNAL", "/caf%C3%A9"],
      ["EXTERNAL", "https://partner.example/deals"],
      ["EXTERNAL", "http://old.example/x"],
    ] as const) {
      const res = await post(H, itemsUrl(menu), { label: `OK ${href}`, linkType, href });
      expect(res.statusCode, `${linkType} ${href}: ${res.body.slice(0, 160)}`).toBe(201);
    }
    await expectRowCount("menuItem", { menuId: menu.id }, 6);

    // 🔴 What is STORED is the string a browser would follow. A tab inside the
    // scheme is removed before the decision — as a browser removes it — so
    // storing the raw input would leave the validator's verdict and the stored
    // value about two different strings. The redirect and short-link services
    // both store the normalised form; this surface nearly did not.
    const tabbed = await post(H, itemsUrl(menu), {
      label: "Tabbed",
      linkType: "EXTERNAL",
      href: "ht\ttps://partner.example/x",
    });
    expect(tabbed.statusCode, tabbed.body.slice(0, 160)).toBe(201);
    expect(tabbed.json().item.href).toBe("https://partner.example/x");

    // The public read serves every accepted one, unchanged.
    const pub = (await publicMenu(menu.slug)).json().items as PublicItem[];
    expect(pub.map((i) => i.href).sort()).toEqual(
      [
        "/",
        "/about",
        "/caf%C3%A9",
        "/products?colour=black",
        "http://old.example/x",
        "https://partner.example/deals",
        "https://partner.example/x",
      ].sort(),
    );
  });

  it("S3c a PATCH cannot introduce an href the create would refuse (#939)", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const menu = await makeMenu(H);
    const item = await makeItem(menu, { label: "Home", linkType: "INTERNAL", href: "/" });

    // The update path merges the patch over the row before validating, so a
    // request changing ONLY the href still has to be judged against the row's
    // link type — and a request changing only the TYPE has to be judged against
    // the row's href. Both directions, because each is a separate code path and
    // only one of them is the obvious one.
    expectFieldValidationError(
      await patch(H, `${itemsUrl(menu)}/${item.id}`, { href: "javascript:alert(1)" }),
      "href",
    );
    expectFieldValidationError(
      await patch(H, `${itemsUrl(menu)}/${item.id}`, { linkType: "EXTERNAL" }),
      "href",
    );
    const row = await prisma.menuItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(row.href, "neither refusal wrote").toBe("/");
    expect(row.linkType).toBe("INTERNAL");
  });

  it("S3d a row written before #939 is reported to the operator and neutralised for the visitor", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const menu = await makeMenu(H);
    const good = await makeItem(menu, { label: "Home", linkType: "INTERNAL", href: "/" });

    // Written the only way it can be written now — directly, as the rows that
    // predate the guard were.
    const legacy = await prisma.menuItem.create({
      data: {
        menuId: menu.id,
        label: "Legacy",
        linkType: "INTERNAL",
        href: "javascript:alert(document.cookie)",
        sortOrder: 1,
      },
    });

    // 🔴 The public, tokenless read drops the href and KEEPS the item: the
    // label still renders, the tree keeps its shape, and the executable payload
    // is gone without waiting for an operator to open a menu they may not know
    // is affected. Wave 6's "report, do not refuse" precedent was about an
    // unquotable shipping rate; this is script execution, and the two do not
    // get the same answer.
    const pub = (await publicMenu(menu.slug)).json().items as PublicItem[];
    expect(pub.map((i) => i.label).sort()).toEqual(["Home", "Legacy"]);
    expect(pub.find((i) => i.label === "Legacy")?.href).toBeNull();
    expect(pub.find((i) => i.label === "Home")?.href).toBe("/");

    // And the ADMIN read says which item it is, beside the field it is about.
    const tree = (await get(H, `/admin/menus/${menu.id}`)).json().menu.items as {
      id: string;
      hrefNavigable: boolean;
    }[];
    expect(tree.find((i) => i.id === legacy.id)?.hrefNavigable).toBe(false);
    expect(tree.find((i) => i.id === good.id)?.hrefNavigable).toBe(true);
  });

  it("S5 🔴 AC1 — a parent from another menu is refused, and neither menu gains an item", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const mine = await makeMenu(H);
    const theirs = await makeMenu(H);
    const foreign = await makeItem(theirs, { label: "Theirs", linkType: "NONE", href: null });

    const res = await post(H, itemsUrl(mine), { label: "Child", href: "/c", parentId: foreign.id });
    expectError(res, 400, "BAD_REQUEST");
    expect(res.json().error.message).toContain("menu");
    await expectRowCount("menuItem", { menuId: mine.id }, 0);
    await expectRowCount("menuItem", { menuId: theirs.id }, 1);
  });

  it("S6 items created in turn hold distinct positions, per parent (#936)", async () => {
    // `createItemForAdmin` used to write `sortOrder` only when the caller sent
    // one, and the column defaults to 0 — so three links added the ordinary way
    // all sat at 0 and their rendered order was a tie-break decided by nothing.
    // The tie was the STARTING state here, which is what made this surface the
    // sharpest of the family: the first drag reorders a set that already
    // collides.
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const menu = await makeMenu(H);
    const a = await makeItem(menu, { label: "A" });
    await makeItem(menu, { label: "B" });
    await makeItem(menu, { label: "C" });
    // The scope is (menu, parent): a child starts again at 0 and does not
    // disturb the roots.
    await makeItem(menu, { label: "A1", parentId: a.id });
    await makeItem(menu, { label: "A2", parentId: a.id });

    const orders = await positions(menu.id);
    const byId = new Map(orders);
    const rows = await prisma.menuItem.findMany({
      where: { menuId: menu.id },
      select: { label: true, parentId: true, sortOrder: true },
      orderBy: [{ parentId: "asc" }, { sortOrder: "asc" }],
    });
    expect(rows.filter((r) => r.parentId === null).map((r) => [r.label, r.sortOrder])).toEqual([
      ["A", 0],
      ["B", 1],
      ["C", 2],
    ]);
    expect(rows.filter((r) => r.parentId === a.id).map((r) => [r.label, r.sortOrder])).toEqual([
      ["A1", 0],
      ["A2", 1],
    ]);
    expect(byId.get(a.id)).toBe(0);
  });

  it("S6b a create after a delete does not reuse a live position (#936)", async () => {
    // 🔴 The row that separates `max + 1` from `count()`. They agree on every
    // input until something is deleted: with items at 0,1,2 the survivors of a
    // delete are 1,2 and there are two of them, so a count hands the next create
    // a 2 that a live row still holds.
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const menu = await makeMenu(H);
    const a = await makeItem(menu, { label: "A" });
    await makeItem(menu, { label: "B" });
    await makeItem(menu, { label: "C" });
    expect((await del(H, `${itemsUrl(menu)}/${a.id}`)).statusCode).toBe(204);

    const d = await makeItem(menu, { label: "D" });
    const orders = await positions(menu.id);
    expect(
      new Set(orders.map((pair) => pair[1])).size,
      `positions collide: ${JSON.stringify(orders)}`,
    ).toBe(3);
    expect(orders.find((pair) => pair[0] === d.id)?.[1]).toBe(3);
  });

  it("S6c 🔴 six parallel creates produce six positions (#936)", async () => {
    // Measured on the spec surface, which has the identical shape:
    // `[0,0,0,0,4,5]`. `max + 1` is itself a check-then-act, so `nextSortOrder`
    // locks the sibling scope first — the scope and not a parent row, because a
    // ROOT item's parent is null and locking a row that does not exist locks
    // nothing while looking exactly like locking something.
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const menu = await makeMenu(H);

    const made = await Promise.all(
      [1, 2, 3, 4, 5, 6].map((n) => post(H, itemsUrl(menu), { label: `P${n}`, href: `/p${n}` })),
    );
    expect(made.map((r) => r.statusCode)).toEqual([201, 201, 201, 201, 201, 201]);

    const orders = await positions(menu.id);
    expect(
      new Set(orders.map((pair) => pair[1])).size,
      `positions collide: ${JSON.stringify(orders)}`,
    ).toBe(6);
  });

  it("S6d refuses a create body that supplies its own sortOrder (#936)", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const menu = await makeMenu(H);

    // The same argument as #881 on the other tree: the reorder is the one writer
    // that takes an order from an operator, and it is total. A supplied index is
    // a position that is a permutation of nothing.
    expectValidationError(
      await post(H, itemsUrl(menu), { label: "A", href: "/a", sortOrder: 7 }),
      "sortOrder",
    );
    await expectRowCount("menuItem", { menuId: menu.id }, 0);
  });

  it("S7/S9/S10/S11 404s an unknown menu, is closed, and leaks nothing", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const menu = await makeMenu(H);
    const body = { label: "About", href: "/about" };

    expectError(await post(H, `/admin/menus/${MISSING}/items`, body), 404);
    expectError(await post({}, itemsUrl(menu), body), 401);
    expectError(await post(GARBAGE, itemsUrl(menu), body), 401);
    expectError(await post(await otherAdmin(), itemsUrl(menu), body), 403);
    await expectRowCount("menuItem", { menuId: menu.id }, 0);

    expectNoPii((await post(H, itemsUrl(menu), body)).json());
  });
});

describe("PATCH /admin/menus/{id}/items/{itemId} — editing and reparenting", () => {
  it("S1/S2/S4 edits, disables with its subtree, and reparents", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const menu = await makeMenu(H);
    const heading = await makeItem(menu, { label: "Products", linkType: "NONE", href: null });
    const child = await makeItem(menu, { label: "Shoes", href: "/shoes", parentId: heading.id });
    const about = await makeItem(menu, { label: "About", href: "/about" });

    expect((await patch(H, `${itemsUrl(menu)}/${about.id}`, { label: "Company" })).statusCode).toBe(
      200,
    );
    await expectPersisted("menuItem", { id: about.id }, { label: "Company", href: "/about" });

    expect(
      (await patch(H, `${itemsUrl(menu)}/${heading.id}`, { isActive: false })).statusCode,
    ).toBe(200);
    expect(labelsOf((await publicMenu(menu.slug)).json().items as PublicItem[])).toEqual([
      "Company",
    ]);
    await expectPersisted("menuItem", { id: child.id }, { label: "Shoes" });

    // A reparent to the parent it already has must not trip the cycle check.
    expect(
      (await patch(H, `${itemsUrl(menu)}/${child.id}`, { parentId: heading.id })).statusCode,
    ).toBe(200);
    // …and a real one re-nests, visibly.
    expect((await patch(H, `${itemsUrl(menu)}/${heading.id}`, { isActive: true })).statusCode).toBe(
      200,
    );
    expect(
      (await patch(H, `${itemsUrl(menu)}/${child.id}`, { parentId: about.id })).statusCode,
    ).toBe(200);
    const pub = (await publicMenu(menu.slug)).json().items as PublicItem[];
    expect(pub.find((i) => i.label === "Company")?.children.map((c) => c.label)).toEqual(["Shoes"]);
    expect(pub.find((i) => i.label === "Products")?.children).toEqual([]);
  });

  it("S4b a moved item lands at the END of its new siblings, not at its old index (#936)", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const menu = await makeMenu(H);
    const home = await makeItem(menu, { label: "Home", linkType: "NONE", href: null });
    const away = await makeItem(menu, { label: "Away", linkType: "NONE", href: null });
    await makeItem(menu, { label: "H1", href: "/h1", parentId: home.id });
    await makeItem(menu, { label: "H2", href: "/h2", parentId: home.id });
    const h3 = await makeItem(menu, { label: "H3", href: "/h3", parentId: home.id });
    const a1 = await makeItem(menu, { label: "A1", href: "/a1", parentId: away.id });

    // `h3` is at 2 under Home; Away has one child at 0. The move used to carry
    // the 2 across — harmless here, and a tie the moment Away grows a third
    // child. It is the create defect re-created by a move, so it is answered the
    // same way: the moved item appends, and only the moved item.
    expect((await patch(H, `${itemsUrl(menu)}/${h3.id}`, { parentId: away.id })).statusCode).toBe(
      200,
    );

    await expectPersisted("menuItem", { id: a1.id }, { sortOrder: 0 });
    await expectPersisted("menuItem", { id: h3.id }, { parentId: away.id, sortOrder: 1 });
    // Asserted at the reader's surface too, because the ordering only matters
    // where somebody sees it (AC3).
    const pub = (await publicMenu(menu.slug)).json().items as PublicItem[];
    expect(pub.find((i) => i.label === "Away")?.children.map((c) => c.label)).toEqual(["A1", "H3"]);
    expect(pub.find((i) => i.label === "Home")?.children.map((c) => c.label)).toEqual(["H1", "H2"]);
  });

  it("S4c a moved item takes its own children with it, in the order they were authored (#936)", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const menu = await makeMenu(H);
    const home = await makeItem(menu, { label: "Home", linkType: "NONE", href: null });
    const away = await makeItem(menu, { label: "Away", linkType: "NONE", href: null });
    await makeItem(menu, { label: "A1", href: "/a1", parentId: away.id });
    const mid = await makeItem(menu, {
      label: "Mid",
      linkType: "NONE",
      href: null,
      parentId: home.id,
    });
    const first = await makeItem(menu, { label: "First", href: "/1", parentId: mid.id });
    const second = await makeItem(menu, { label: "Second", href: "/2", parentId: mid.id });

    // Only the moved item joins a sibling set it was never ordered against. Its
    // children are still each other's siblings, so re-appending them would be a
    // second defect wearing the first one's repair.
    expect((await patch(H, `${itemsUrl(menu)}/${mid.id}`, { parentId: away.id })).statusCode).toBe(
      200,
    );

    await expectPersisted("menuItem", { id: mid.id }, { parentId: away.id, sortOrder: 1 });
    await expectPersisted("menuItem", { id: first.id }, { sortOrder: 0 });
    await expectPersisted("menuItem", { id: second.id }, { sortOrder: 1 });
    const pub = (await publicMenu(menu.slug)).json().items as PublicItem[];
    const moved = pub.find((i) => i.label === "Away")?.children.find((c) => c.label === "Mid");
    expect(moved?.children.map((c) => c.label)).toEqual(["First", "Second"]);
  });

  it("S4d refuses an update body that supplies its own sortOrder (#936)", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const menu = await makeMenu(H);
    const item = await makeItem(menu, { label: "A", href: "/a" });

    expectValidationError(
      await patch(H, `${itemsUrl(menu)}/${item.id}`, { sortOrder: 7 }),
      "sortOrder",
    );
    await expectPersisted("menuItem", { id: item.id }, { sortOrder: 0 });
  });

  it("S3 🔴 AC1 — itself, its own descendant, and another menu's item are three refusals with the tree unchanged", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const menu = await makeMenu(H);
    const root = await makeItem(menu, { label: "Products", linkType: "NONE", href: null });
    const child = await makeItem(menu, { label: "Shoes", href: "/shoes", parentId: root.id });
    const other = await makeMenu(H);
    const foreign = await makeItem(other, { label: "Theirs", linkType: "NONE", href: null });

    const before = await prisma.menuItem.findMany({
      where: { menuId: menu.id },
      orderBy: { label: "asc" },
      select: { id: true, parentId: true, label: true },
    });

    const own = await patch(H, `${itemsUrl(menu)}/${root.id}`, { parentId: root.id });
    expectError(own, 400, "BAD_REQUEST");
    expect(own.json().error.message).toContain("own parent");

    const cycle = await patch(H, `${itemsUrl(menu)}/${root.id}`, { parentId: child.id });
    expectError(cycle, 400, "BAD_REQUEST");
    expect(cycle.json().error.message).toContain("descendant");

    const cross = await patch(H, `${itemsUrl(menu)}/${child.id}`, { parentId: foreign.id });
    expectError(cross, 400, "BAD_REQUEST");
    expect(cross.json().error.message).toContain("menu");

    // Rejected, and rejected BEFORE writing — the two look the same from the
    // response, so the tree is read back whole.
    const after = await prisma.menuItem.findMany({
      where: { menuId: menu.id },
      orderBy: { label: "asc" },
      select: { id: true, parentId: true, label: true },
    });
    expect(after).toEqual(before);
  });

  it("S5/S6/S9/S10/S11 validates, scopes to its menu, is closed and leaks nothing", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const menu = await makeMenu(H);
    const item = await makeItem(menu, { label: "About", href: "/about" });
    const other = await makeMenu(H);
    const foreign = await makeItem(other, { label: "Theirs", href: "/t" });
    const iconId = await anIcon(H);

    // A bad FIELD is one envelope on this surface since #939: 422 with
    // `details.fields`. An undeclared property is still the schema's 400
    // `REQUEST_VALIDATION`, and the two staying different is the point — one is
    // a value the operator chose, the other is a request the API never had.
    expectFieldValidationError(
      await patch(H, `${itemsUrl(menu)}/${item.id}`, { linkType: "NONE" }),
      "href",
    );
    expectFieldValidationError(
      await patch(H, `${itemsUrl(menu)}/${item.id}`, { iconSlug: "star", iconAssetId: iconId }),
      "iconSlug",
    );
    expectValidationError(await patch(H, `${itemsUrl(menu)}/${item.id}`, { nope: 1 }), "nope");
    await expectPersisted("menuItem", { id: item.id }, { label: "About", linkType: "INTERNAL" });

    // An item of another menu is a 404 here, not a 400: it is a missing
    // resource at this address rather than a bad body.
    expectError(await patch(H, `${itemsUrl(menu)}/${foreign.id}`, { label: "Stolen" }), 404);
    await expectPersisted("menuItem", { id: foreign.id }, { label: "Theirs", menuId: other.id });
    expectError(await patch(H, `${itemsUrl(menu)}/${MISSING}`, { label: "X" }), 404);

    expectError(await patch({}, `${itemsUrl(menu)}/${item.id}`, { label: "X" }), 401);
    expectError(await patch(GARBAGE, `${itemsUrl(menu)}/${item.id}`, { label: "X" }), 401);
    expectError(
      await patch(await otherAdmin(), `${itemsUrl(menu)}/${item.id}`, { label: "X" }),
      403,
    );
    await expectPersisted("menuItem", { id: item.id }, { label: "About" });

    expectNoPii((await patch(H, `${itemsUrl(menu)}/${item.id}`, { label: "Fine" })).json());
  });

  it("S7 ✅ #935 — deleting the icon asset must not leave the cached menu serving its URL", async () => {
    // Fixed in W8.4. Both halves, because the issue reports both: the delete
    // guard now asks the orphan report's own question — every DECLARED relation,
    // not just `Attachment` rows and a text scan of entry JSON — so an icon is a
    // use here exactly as it is there; and `deleteMedia` busts `menu:v2:<slug>`
    // for every menu that rendered it, which it never did (through the index
    // each menu files what it rendered in, since #1319).
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const menu = await makeMenu(H);
    const item = await makeItem(menu, { label: "About", href: "/about" });
    const iconId = await anIcon(H);
    expect(
      (await patch(H, `${itemsUrl(menu)}/${item.id}`, { iconAssetId: iconId })).statusCode,
    ).toBe(200);

    const warm = (await publicMenu(menu.slug)).json().items as PublicItem[];
    expect(warm[0]?.icon?.url).toContain(iconId);

    const removed = await del(H, `/admin/media/${iconId}`);
    expect(removed.statusCode, "an asset a menu points at should not delete unremarked").toBe(409);
    await expectPersisted("menuItem", { id: item.id }, { iconAssetId: iconId });

    await del(H, `/admin/media/${iconId}?force=true`);
    await expectPersisted("menuItem", { id: item.id }, { iconAssetId: null });
    const after = (await publicMenu(menu.slug)).json().items as PublicItem[];
    expect(after[0]?.icon, "the cached menu still serves the deleted asset's URL").toBeNull();
  });
});

describe("DELETE /admin/menus/{id}/items/{itemId} — one request, a whole section", () => {
  it("S1/S2/S3 takes the subtree with it, leaves the siblings, and the public read follows", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const menu = await makeMenu(H);
    const heading = await makeItem(menu, { label: "Products", linkType: "NONE", href: null });
    const child = await makeItem(menu, { label: "Shoes", href: "/shoes", parentId: heading.id });
    const grandchild = await makeItem(menu, { label: "Boots", href: "/boots", parentId: child.id });
    const sibling = await makeItem(menu, { label: "About", href: "/about" });

    // 🔴 Warm the cache before the write. A cold cache renders the correct tree
    // for the wrong reason and would pass against a bust that never ran.
    const warm = await publicMenu(menu.slug);
    expect(labelsOf(warm.json().items as PublicItem[]).sort()).toEqual(
      ["About", "Boots", "Products", "Shoes"].sort(),
    );

    expect((await del(H, `${itemsUrl(menu)}/${heading.id}`)).statusCode).toBe(204);

    // The 204 says nothing about how much went, so every depth is counted.
    for (const id of [heading.id, child.id, grandchild.id]) await expectGone("menuItem", { id });
    await expectPersisted("menuItem", { id: sibling.id }, { label: "About" });
    await expectRowCount("menuItem", { menuId: menu.id }, 1);

    expect(labelsOf((await publicMenu(menu.slug)).json().items as PublicItem[])).toEqual(["About"]);
  });

  it("S4/S5/S7/S8 scopes to its menu, 404s a second delete, and is closed", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const menu = await makeMenu(H);
    const item = await makeItem(menu, { label: "About", href: "/about" });
    const other = await makeMenu(H);
    const foreign = await makeItem(other, { label: "Theirs", linkType: "NONE", href: null });
    await makeItem(other, { label: "Under theirs", href: "/u", parentId: foreign.id });

    expectError(await del(H, `${itemsUrl(menu)}/${foreign.id}`), 404);
    await expectRowCount("menuItem", { menuId: other.id }, 2);

    expectError(await del({}, `${itemsUrl(menu)}/${item.id}`), 401);
    expectError(await del(GARBAGE, `${itemsUrl(menu)}/${item.id}`), 401);
    expectError(await del(await otherAdmin(), `${itemsUrl(menu)}/${item.id}`), 403);
    await expectPersisted("menuItem", { id: item.id }, { label: "About" });

    expect((await del(H, `${itemsUrl(menu)}/${item.id}`)).statusCode).toBe(204);
    expectError(await del(H, `${itemsUrl(menu)}/${item.id}`), 404);
    expectError(await del(H, `${itemsUrl(menu)}/${MISSING}`), 404);
  });
});

describe("PATCH /admin/menus/{id}/items/reorder — one sibling set at a time", () => {
  it("S1/S2/S3 🔴 AC2 — renumbers within a parent and the public tree follows on the next read", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const menu = await makeMenu(H);
    const a = await makeItem(menu, { label: "A", href: "/a" });
    const b = await makeItem(menu, { label: "B", href: "/b" });
    const c = await makeItem(menu, { label: "C", href: "/c" });
    const x = await makeItem(menu, { label: "X", href: "/x", parentId: a.id });
    const y = await makeItem(menu, { label: "Y", href: "/y", parentId: a.id });

    // The roots already hold 0,1,2 from their creates (#936) — this used to need
    // a reorder first, because a new item had no position and the "before" order
    // was a tie that made the assertion meaningless.
    const warm = await publicMenu(menu.slug);
    expect((warm.json().items as PublicItem[]).map((i) => i.label)).toEqual(["A", "B", "C"]);

    const res = await patch(H, `${itemsUrl(menu)}/reorder`, { orderedItemIds: [c.id, a.id, b.id] });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(await positions(menu.id)).toEqual(
      expect.arrayContaining([
        [c.id, 0],
        [a.id, 1],
        [b.id, 2],
      ]),
    );
    // 🔴 AC2's other half: the cache was hot, and the public tree is new.
    const after = await publicMenu(menu.slug);
    expect((after.json().items as PublicItem[]).map((i) => i.label)).toEqual(["C", "A", "B"]);

    // A named parent reorders that parent's children and leaves the roots alone.
    expect(
      (
        await patch(H, `${itemsUrl(menu)}/reorder`, {
          parentId: a.id,
          orderedItemIds: [y.id, x.id],
        })
      ).statusCode,
    ).toBe(200);
    const nested = (await publicMenu(menu.slug)).json().items as PublicItem[];
    expect(nested.map((i) => i.label)).toEqual(["C", "A", "B"]);
    expect(nested.find((i) => i.label === "A")?.children.map((k) => k.label)).toEqual(["Y", "X"]);
  });

  it("S4/S7 refuses an id from another parent, another menu, and an empty list — with nothing moved", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const menu = await makeMenu(H);
    const a = await makeItem(menu, { label: "A", href: "/a" });
    const b = await makeItem(menu, { label: "B", href: "/b" });
    const child = await makeItem(menu, { label: "X", href: "/x", parentId: a.id });
    const other = await makeMenu(H);
    const foreign = await makeItem(other, { label: "Theirs", href: "/t" });
    expect(
      (await patch(H, `${itemsUrl(menu)}/reorder`, { orderedItemIds: [a.id, b.id] })).statusCode,
    ).toBe(200);
    const before = await positions(menu.id);

    // A child of another parent is not a sibling at root — 400, atomic.
    expectError(
      await patch(H, `${itemsUrl(menu)}/reorder`, { orderedItemIds: [b.id, child.id] }),
      400,
    );
    expectError(
      await patch(H, `${itemsUrl(menu)}/reorder`, { orderedItemIds: [b.id, foreign.id] }),
      400,
    );
    expectValidationError(
      await patch(H, `${itemsUrl(menu)}/reorder`, { orderedItemIds: [] }),
      "orderedItemIds",
    );
    expectValidationError(
      await patch(H, `${itemsUrl(menu)}/reorder`, { orderedItemIds: [a.id], nope: 1 }),
      "nope",
    );

    expect(await positions(menu.id)).toEqual(before);
    await expectPersisted("menuItem", { id: foreign.id }, { menuId: other.id, sortOrder: 0 });
  });

  it("S5/S6 a reorder must be a permutation of the parent's children (#936)", async () => {
    // The guard checked membership and never completeness, and `reorderItems`
    // maps the array to updateMany(sortOrder: index) inside a $transaction —
    // atomic with each other, silent about everything outside the array. The
    // fourth surface in this repository with that shape; #843, #881 and #903
    // were the others.
    // 🔴 `entry-block.repository.ts` was named as the one that gets it right. It
    // compares set SIZES, which accepts [a,a,b,c] over {a,b,c} — the duplicate
    // row below. Copying it would have brought the hole along.
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const menu = await makeMenu(H);
    const a = await makeItem(menu, { label: "A", href: "/a" });
    const b = await makeItem(menu, { label: "B", href: "/b" });
    const c = await makeItem(menu, { label: "C", href: "/c" });

    const subset = await patch(H, `${itemsUrl(menu)}/reorder`, { orderedItemIds: [a.id, b.id] });
    expect(subset.statusCode, "a partial order leaves a sibling sharing a position").toBe(400);
    const dupe = await patch(H, `${itemsUrl(menu)}/reorder`, {
      orderedItemIds: [a.id, a.id, b.id, c.id],
    });
    expect(dupe.statusCode, "a duplicated id is not a permutation").toBe(400);

    const orders = await positions(menu.id);
    expect(
      new Set(orders.map((pair) => pair[1])).size,
      `positions collide: ${JSON.stringify(orders)}`,
    ).toBe(3);
  });

  it("S8/S9/S10/S11 404s an unknown menu, is gated, and is closed", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const menu = await makeMenu(H);
    const a = await makeItem(menu, { label: "A", href: "/a" });
    const b = await makeItem(menu, { label: "B", href: "/b" });
    const url = `${itemsUrl(menu)}/reorder`;
    const body = { orderedItemIds: [b.id, a.id] };

    expectError(await patch(H, `/admin/menus/${MISSING}/items/reorder`, body), 404);
    expectError(await patch({}, url, body), 401);
    expectError(await patch(GARBAGE, url, body), 401);
    expectError(await patch(await otherAdmin(), url, body), 403);

    await setMenusFeature(H, false);
    try {
      expectError(await patch(H, url, body), 404);
    } finally {
      await setMenusFeature(H, true);
    }

    expectNoPii((await patch(H, url, body)).json());
  });
});
