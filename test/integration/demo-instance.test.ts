import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { Ajv } from "ajv";
import { composeFirstParty } from "../helpers/composition.js";
import { useLocalMedia } from "../helpers/local-media.js";

/**
 * A demo instance somebody can open (M62b T62.6, #28).
 *
 * ## The assertion that is actually worth making
 *
 * "The seeder ran" proves nothing — it can run and leave every admin screen
 * blank. So AC 1 is checked by WALKING THE GENERATED ENDPOINT INVENTORY:
 * every admin surface that returns a list is called, and one that comes back
 * empty fails, naming itself.
 *
 * The corpus is derived from `docs/endpoints/openapi.json`, so a surface added
 * next month is checked without anybody remembering to add it here. The
 * exemptions are a ratchet: an entry that no longer applies fails too, because
 * a stale exemption is a screen nobody is checking that everybody believes is
 * checked.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const mockNotify = vi.hoisted(() => ({ notify: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdmin } = await import("../helpers/actors.js");
const { seedDemoInstance, DEMO_ADMIN_EMAIL, measureOccupancy } =
  await import("../../scripts/dummy/demo.js");
const { isReservedEmail } = await import("../../scripts/dummy/plan.js");
const { TYPE_KEY_PATTERN } = await import("../../src/models/content/type-key.js");
const { widgetConfigSchema } = await import("../../src/models/helpdesk/widget-config.schemas.js");
const { verifyPassword } = await import("../../src/utils/password.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * Admin surfaces that are legitimately empty in a demo, and why.
 *
 * A ratchet, not a mute button: a surface listed here that turns out to be
 * populated fails, so an entry cannot outlive its reason.
 */
const EXPECTED_EMPTY: Readonly<Record<string, string>> = {
  // --- a record of what people DID. Inventing it invents history -----------
  //
  // These are not lists of things an operator configures; they are what the
  // system wrote down about events. A demo that ships with entries in them is
  // showing somebody a past that did not happen, and the first operator to
  // trust one has been taught to trust a fiction.
  //
  // The audit log is not here since M71 T71.10: it holds the install's own
  // `recipe.applied` entries, which happened.
  "/admin/service-clients/":
    "the outside services that call with a key of their own (M81 T81.13). A client is a " +
    "credential's owner, and a demo that shipped with one would ship either a key everybody " +
    "who read the seed holds or a client nobody can call as. A demo also composes no module " +
    "with a `service` route, so there is no scope to give one. An instance has none until an " +
    "operator makes one.",
  "/admin/automation/providers":
    "the outside AI vendors an operator connected (F-226). One is an address and a key that costs " +
    "money, so a demo has none until an operator adds their own.",
  "/admin/automation/suggestion-quality":
    "how often people kept what the assistant suggested (F-261). Nobody in a demo has been " +
    "suggested anything, and a figure invented here is one somebody would choose a model by.",
  "/admin/webhooks/":
    "the URLs the instance tells of its events (#1246). The feature ships off, and a demo that " +
    "subscribed one would send every order and entry it makes to a stranger's server, signed " +
    "with a secret everybody who read the seed holds. An instance has none until an operator " +
    "makes one, for a receiver of its own.",
  "/admin/webhooks/events":
    "the events a webhook receiver can be sent (#1246 T7). Not rows of the demo's: the list is " +
    "the composition's, and it answers 404 here because the `webhooks` feature ships off, and " +
    "the demo leaves it off for the reason above.",
  "/admin/documents/":
    "the documents an instance asks its users to accept (M80 T80.15). They are the operator's own " +
    "legal text. A demo that shipped with terms would be showing made-up terms as the " +
    "instance's, and the first route guarded by one would ask every demo visitor to agree to " +
    "them. An instance has none until an operator writes one.",
  "/admin/support-visits/":
    "support sessions somebody opened into a customer's account (M64 T64.2). It is the audit log " +
    "one question narrower, and it inherits that entry's reasoning with one edge of its own: a " +
    "demo shipping with a visit would be showing an operator that somebody went into a named " +
    "person's account, on a date, and read their orders. Of everything in this product, that is " +
    "the row it would be worst to invent.",
  "/admin/links/checks":
    "outbound link checks somebody ran (M65 T65.5). A run is a record of this server having made " +
    "real requests to real hosts at a real moment, and its findings are claims about whether " +
    "those hosts answered. Seeding one would be inventing an outcome for a request nobody made \u2014 " +
    "and the demo's own seeded content contains no external links to have checked, so a fabricated " +
    "run would be a report about URLs that are not there. An operator presses the button and gets " +
    "a real one in seconds.",
  "/admin/security/login-attempts": "who tried to sign in. Nobody has.",
  "/admin/storage/migrations":
    "migrations between storage locations somebody ran (#158 C). A run is a record of files " +
    "having been copied between two real stores and checked; a demo has one location, so there " +
    "was nowhere to move anything to.",
  "/admin/storage/locations":
    "storage locations configured in the panel (#158 A). Each one is a real bucket with real " +
    "credentials, sealed in the secret box; a demo has neither, and a location it could not " +
    "reach would fail its own connection test on the first screen that shows it. The demo's " +
    "files live in the environment's location, which this list does not hold.",
  "/admin/security/ip-blocks":
    "addresses this instance has punished. A demo shipping with one is a demo of a punishment " +
    "nobody earned, and it is the screen an operator most needs to read as real.",
  "/admin/links/not-found": "paths visitors asked for and did not get. A demo has had no visitors.",
  "/admin/refund-attempts/":
    "money that was sent back. The demo's orders reach their states through the workflow, not " +
    "through a gateway, so no refund was ever attempted — and a fabricated refund record is the " +
    "one row in this product it would be worst to invent.",
  "/admin/payments/transactions":
    "the same, one step earlier: what a gateway said about a payment. The demo takes no payments.",
  "/admin/exports/jobs": "exports somebody ran. Nobody has run one.",
  "/admin/i18n/review/":
    "drafts a machine translated and a human has not approved. A demo configures no translation " +
    "provider, so nothing was ever machine-translated.",
  "/admin/i18n/translation-memory/": "what those translations taught the memory. See above.",
  "/admin/i18n/translation-memory/savings": "the spend that memory avoided — of nothing.",

  "/admin/fiscal-documents/":
    "invoices and credit notes. An invoice is issued when an order is paid, with a number from a " +
    "series that may have no gap and the seller's legal identity on it. The demo's orders are " +
    "generated rows nobody paid for, and an invented tax document is one nobody could tell from a " +
    "real one. The first real payment issues the first.",
  "/admin/notifications/deliveries/":
    "what the instance sent, and to whom. A demo writes to nobody, so nothing was delivered.",
  "/admin/inventory/stocktakes":
    "counts somebody made of the shelf. A seeded one would be a count nobody did, and closing it " +
    "would move stock to match. Opening one is one press at the desk.",
  "/admin/privacy/requests":
    "people who asked for their data, or to be erased. Nobody has asked, and a seeded request is " +
    "a legal deadline on an invented person, which the erasure job would carry out.",

  // --- a process that is in flight, and nobody's is ------------------------
  "/admin/claims/":
    "returns and complaints in progress. A demo shows the desk; putting a dispute on it invents " +
    "a customer who is unhappy, and every screen downstream then explains a fiction.",
  "/admin/reservations/":
    "stock held for carts that are open right now. A hold is a live thing with a timer on it, and " +
    "a seeded one is either already expired or permanently about to be.",
  "/admin/cases/documents":
    "the papers applicants uploaded and nobody has reviewed yet (F-246). It is `/admin/cases/` " +
    "above, one level down: a document is an identity paper of a named applicant, so there is " +
    "no honest one to invent, and a queue of invented ones would be a queue of work for nobody.",
  "/admin/cases/":
    "applications customers submitted (M22). It reaches this census only now: its 200 declared " +
    "an open root until #922, so no array was visible to look for. The `/admin/claims/` argument " +
    "applies here in its strongest form \u2014 a case is a named person's application, with the " +
    "documents they uploaded and the status history of somebody reading them. Seeding one " +
    "invents an applicant, invents what they sent, and invents the decisions an officer took " +
    "about their life. The case TYPES an operator configures are content and are seeded; what " +
    "people submitted to them is not ours to invent.",

  // --- a fault. A demo with one is a demo of a defect ----------------------
  "/admin/media/orphans":
    "files nothing references — a cleanup queue. A healthy instance's is empty, and seeding one " +
    "would mean shipping a demo with a known problem in it so that a screen is not blank.",

  // --- the surface needs a parameter; emptiness is not about content -------
  //
  // Each of these answers a QUESTION rather than listing a table, and asked
  // with no question it returns nothing (or 400). Seeding cannot change that.
  "/admin/search/": "a query endpoint. With no `q` there is nothing to return.",
  "/admin/i18n/coverage":
    "a coverage REPORT for one entity type in one locale, both named in the query \u2014 so a " +
    "bare GET is a 400 rather than an empty list. Visible to this census only since #922 " +
    "declared its response shape; the emptiness is the missing parameters, not missing content.",
  "/admin/divisions/search":
    "the same, over places (M54 T54.9). `q` is REQUIRED by its querystring schema, so with no question it is a 400 rather than an empty page — and the places themselves are seeded and reachable at `/admin/divisions/`.",
  "/admin/saved-views/": "scoped to an owner type the caller names.",
  "/admin/permissions/explain": "explains ONE capability, named in the query.",
  // 🔴 `/admin/entries/filters` used to live here, with the reason "the filters
  // available for a content TYPE, named in the query" — which was not even why
  // it was empty. It takes no type; it defaulted to `admin_entries`, a surface
  // no filter in the registry declares, so it answered `{"filters":[]}` for
  // every input (#1012). W7.21 made it report the four narrowings the admin
  // entry list really applies, so it is populated and the ratchet below caught
  // the row outliving its reason — which is what the ratchet is for.
  "/admin/orders/drafts/lookup/customers": "a typeahead over a search term.",
  "/admin/orders/drafts/lookup/pieces": "the same, for stock.",

  // --- configuration a demo should NOT invent ------------------------------
  "/admin/export-destinations/":
    "🔒 where exports are delivered — an external endpoint AND its credentials. Inventing one " +
    "would put a fake credential in the demo, which is the thing AC4 forbids, and a real one is " +
    "unthinkable.",
  "/admin/export-schedules/":
    "a timer that would run exports on a demo box, unattended, for nobody. Same for the report " +
    "schedules below: a demo should not do work while it is not being looked at.",
  "/admin/report-schedules/": "the same, for reports.",
  "/admin/export-presets/":
    "saved column choices for an export somebody ran. It belongs to a person's habits, not to an " +
    "instance's configuration.",
  "/admin/exports/quota":
    "per-definition overrides of the export allowance. Empty means every definition takes the " +
    "instance default, which is the correct configuration rather than a missing one.",

  // --- the developer tier, which the demo's admin does not hold ------------
  //
  // 403 by design, not by content: `/admin/system/*` is gated on
  // `instance:manage` alone (M74 D74.7), and a super_admin, the business
  // owner, does not run upgrades. The ratchet keeps D74.7 honest: if these
  // ever answered the demo's admin, they would be full, and this list would
  // fail for claiming otherwise.
  "/admin/system/info":
    "the version, modules and last upgrade the instance runs: the developer tier's (D74.7).",
  "/admin/system/extension-points":
    "what the build lets a module extend: the developer tier's, like `/admin/system/info`.",
  "/admin/system/queues":
    "the background queues and their failed jobs: the developer tier's, like `/admin/system/info`.",
  "/admin/i18n/locales":
    "the instance's languages, gated on `locales:manage` (D-012 D): the developer tier's, like " +
    "`/admin/system/info`.",
  "/admin/i18n/locales/impact":
    "what a new default language leaves without a fallback: the developer tier's, like " +
    "`/admin/i18n/locales`.",
  "/admin/i18n/messages":
    "the system's messages in one language (D-012 C): `locale` is REQUIRED by its querystring " +
    "schema, so a bare GET is a 400 rather than an empty page. With a locale it lists every " +
    "message of the catalogues, which no seed is needed for.",

  // --- the module is not run -----------------------------------------------
  "/admin/chat-bots/updates":
    "what a messenger posted. The `chat_bots` module runs only where an instance names it, and a " +
    "demo does not: a bot is a token, and a demo that shipped one would hand it to everybody.",

  "/admin/helpdesk/conversations":
    "an organisation's support conversations. The `helpdesk` module runs only where an instance " +
    "names it, and a demo does not: its desk is opt-in, and a conversation is a person's message.",
  "/admin/helpdesk/canned-replies":
    "an organisation's canned replies (#182 C11). The same `helpdesk` module, which a demo does " +
    "not run: with no desk there is no route, and no reply could be seeded that anybody could open.",
  "/admin/helpdesk/widgets":
    "an organisation's chat widgets (#183 D2). The same `helpdesk` module, which this demo app " +
    "does not run, so the route is not here. The demo still seeds one widget (`seedChatWidget`, " +
    "asserted below), so an instance that runs the module on the demo's data lists it.",
  "/admin/helpdesk/bans":
    "the visitors and addresses an organisation banned (#183 D9). The same `helpdesk` module, " +
    "not run here; and with it run the list would still be empty, on purpose: a ban answers a " +
    "real visitor's misconduct, and a demo that showed one would teach operators to ban by default.",
  "/admin/helpdesk/operators":
    "who may take a conversation (#183). The same `helpdesk` module, not run here; with it run, " +
    "the list is the organisation's operators who hold `helpdesk:work` there.",

  // --- the feature is off -------------------------------------------------
  "/admin/wallet/top-up-products/":
    "404, because the `wallet` feature is off by default and a disabled feature hides its own " +
    "existence (M23 D3). And with it on there would still be nothing honest to show: a top-up " +
    "product is sold through a store's receipt provider, and a demo connects no store.",
  "/admin/wallets/":
    "404, because the `wallet` feature is off by default and a disabled feature hides its own " +
    "existence (M23 D3). A demo that switched it on would be demonstrating a surface most " +
    "instances will never enable.",
  "/admin/wallet/deposits/":
    "404, for the same reason: the `wallet` feature is off by default (M23 D3), and with no " +
    "wallet nobody has topped one up (M81 T81.10).",
};

interface ListSurface {
  path: string;
  arrays: string[];
}

/** Every admin GET with no path parameter whose 200 body carries an array. */
/**
 * Where a list's response carries a catalogue beside its records, the array
 * that holds the records. The catalogue is what an operator may choose from,
 * not something an operator made, and its being full says nothing about
 * whether the demo filled the list: `/admin/service-clients/` lists the scopes
 * a client may be given (the kernel declares `kernel:public_read`, #286) beside
 * the clients, and a demo has no client.
 */
const RECORDS_OF: Readonly<Record<string, string>> = {
  "/admin/service-clients/": "serviceClients",
};

function adminListSurfaces(): ListSurface[] {
  const spec = JSON.parse(
    readFileSync(join(process.cwd(), "docs", "endpoints", "openapi.json"), "utf8"),
  ) as {
    paths: Record<
      string,
      Record<
        string,
        { responses?: Record<string, { content?: Record<string, { schema?: SchemaNode }> }> }
      >
    >;
  };
  const surfaces: ListSurface[] = [];
  for (const [path, operations] of Object.entries(spec.paths)) {
    if (!path.startsWith("/admin") || path.includes("{")) continue;
    const get = operations.get;
    if (!get) continue;
    const schema = get.responses?.["200"]?.content?.["application/json"]?.schema;
    const all = Object.entries(schema?.properties ?? {})
      .filter(([, value]) => value?.type === "array")
      .map(([key]) => key);
    const records = RECORDS_OF[path];
    if (records !== undefined && !all.includes(records)) {
      throw new Error(
        `RECORDS_OF names \`${records}\` for ${path}, which its response has no array of`,
      );
    }
    const arrays = records !== undefined ? [records] : all;
    if (arrays.length) surfaces.push({ path, arrays });
  }
  return surfaces;
}

interface SchemaNode {
  type?: string;
  properties?: Record<string, SchemaNode>;
}

describe("the demo instance (T62.6)", () => {
  let app: FastifyInstance;
  let cookie: string;
  let adminPassword: string;

  // The demo recipe names placeholder images, and stores them (#192).
  useLocalMedia();

  beforeAll(async () => {
    await resetDatabase();
    fakeRedis.store.clear();
    const result = await seedDemoInstance(prisma, { seed: 42, locale: "en" });
    adminPassword = result.adminPassword;
    app = await buildApp();
    await app.ready();
    cookie = (await asAdmin(app)).cookie;
  }, 180_000);

  afterAll(async () => {
    await app.close();
  });

  it("🔴 names every content type the way the API does, and lists every routable one (#1144)", async () => {
    // The seeds write types straight through Prisma, past the write's key
    // grammar, and nineteen of them used `_` where the write allowed only `-`.
    // When W7.21 gave `GET /content/{typeKey}` the write's pattern, every
    // routable seeded type answered 400 to its own list. This reads what the
    // seeds actually wrote, not a list of what they are meant to write.
    const grammar = new RegExp(TYPE_KEY_PATTERN);
    const types = await prisma.contentType.findMany({
      select: { key: true, kind: true, isRoutable: true, isActive: true },
    });
    expect(types.length, "the seed wrote no content types").toBeGreaterThan(20);
    expect(types.filter((t) => !grammar.test(t.key)).map((t) => t.key)).toEqual([]);

    const listable = types.filter((t) => t.kind === "COLLECTION" && t.isRoutable && t.isActive);
    expect(listable.length).toBeGreaterThan(3);
    for (const type of listable) {
      const res = await app.inject({ method: "GET", url: `/content/${type.key}` });
      expect(res.statusCode, `GET /content/${type.key}: ${res.body.slice(0, 160)}`).toBe(200);
    }
  });

  it("🔒 refuses to run twice — the second run meets a database in use", async () => {
    // AC2's runtime half, against the instance the first run produced.
    await expect(seedDemoInstance(prisma, { seed: 42, locale: "en" })).rejects.toThrow(
      /already in use/,
    );
  });

  it("leaves a working admin login on a reserved domain", async () => {
    const admin = await prisma.user.findUniqueOrThrow({
      where: { email: DEMO_ADMIN_EMAIL },
      include: { roleAssignments: { include: { role: true } } },
    });
    expect(isReservedEmail(admin.email!)).toBe(true);
    expect(admin.role).toBe("ADMIN");
    // Since #537 an admin holding no role can do nothing at all.
    expect(admin.roleAssignments.map((a) => a.role.key)).toContain("super_admin");
    expect(await verifyPassword(admin.passwordHash!, adminPassword)).toBe(true);
  });

  it("🔒 puts no address in the database that could reach a person (AC4)", async () => {
    const users = await prisma.user.findMany({ select: { email: true } });
    expect(users.length).toBeGreaterThan(0);
    const reachable = users.map((u) => u.email!).filter((email) => !isReservedEmail(email));
    expect(reachable, "generated addresses on a routable domain").toEqual([]);

    // Orders carry their own email snapshot, which is a second place the same
    // mistake can be made.
    const orders = await prisma.order.findMany({ select: { email: true } });
    expect(orders.map((o) => o.email).filter((email) => !isReservedEmail(email))).toEqual([]);
  });

  it("reports itself as occupied afterwards", async () => {
    const occupancy = await measureOccupancy(prisma);
    expect(occupancy.orders).toBeGreaterThan(0);
    // …and every account it made is on a reserved domain, so the emptiness
    // guard's own "real people" count stays zero. The two properties are the
    // same fact from two directions.
    expect(occupancy.realUsers).toBe(0);
  });

  /**
   * What a run PRODUCED, in a form two runs can be compared by.
   *
   * Names and titles, not just ids: ids are cuids and differ by design, and a
   * fingerprint over them would be a test that always fails. What must be
   * reproducible is the invented CONTENT — the same customers, the same
   * catalogue, the same orders — which is what somebody re-running a demo to
   * show the same screen actually needs.
   */
  async function fingerprint(): Promise<string> {
    const [users, entries, orders] = await Promise.all([
      prisma.user.findMany({ select: { email: true, firstName: true, lastName: true } }),
      prisma.entry.findMany({ select: { slug: true, title: true } }),
      prisma.order.findMany({ select: { orderNumber: true, totalCents: true } }),
    ]);
    const rows = [
      // …minus the accounts this FILE created to call the API with. They are
      // the harness, not the demo's output, and including them would make the
      // comparison depend on how many tests ran before it.
      ...users
        .filter((u) => !u.email!.endsWith("@actors.test"))
        .map((u) => `user:${u.email}:${u.firstName}:${u.lastName}`),
      ...entries.map((e) => `entry:${e.slug}:${e.title}`),
      ...orders.map((o) => `order:${o.orderNumber}:${o.totalCents}`),
    ];
    return rows.sort().join("\n");
  }

  it("fills every admin list surface, or says why one is empty (AC1)", async () => {
    const surfaces = adminListSurfaces();
    // The corpus is real, not a stub — if this ever collapses to a handful the
    // walk below would pass while measuring nothing.
    expect(surfaces.length).toBeGreaterThan(50);

    const empty: string[] = [];
    const unexpectedlyFull: string[] = [];
    const notServed: string[] = [];
    for (const surface of surfaces) {
      const exempt = surface.path in EXPECTED_EMPTY;
      // A module the demo does not run has no route to ask: asking would be a
      // broken link of this walk's own, on the screen that collects them.
      if (!app.hasRoute({ method: "GET", url: surface.path })) {
        notServed.push(surface.path);
        if (!exempt) empty.push(`${surface.path}  [no such route here]`);
        continue;
      }
      const res = await app.inject({ method: "GET", url: surface.path, headers: { cookie } });
      // A non-200 is not a content question — the surface wants a parameter, or
      // its feature is off. It still has to be EXPLAINED, so it goes through the
      // same ratchet rather than being skipped.
      const populated =
        res.statusCode === 200 &&
        surface.arrays.some(
          (key) => ((res.json() as Record<string, unknown[]>)[key]?.length ?? 0) > 0,
        );
      const label =
        res.statusCode === 200
          ? `${surface.path}  [${surface.arrays.join(", ")}]`
          : `${surface.path}  [HTTP ${res.statusCode}]`;
      if (!populated && !exempt) empty.push(label);
      if (populated && exempt) unexpectedlyFull.push(surface.path);
    }

    // Every other surface was asked.
    expect(notServed).toEqual([
      "/admin/chat-bots/updates",
      "/admin/helpdesk/bans",
      "/admin/helpdesk/canned-replies",
      "/admin/helpdesk/conversations",
      "/admin/helpdesk/operators",
      "/admin/helpdesk/widgets",
    ]);
    expect(
      empty,
      `these admin surfaces have nothing to show in a demo. Seed them, or add them to\n` +
        `EXPECTED_EMPTY in this file WITH the reason a demo cannot fill them:\n  ` +
        empty.join("\n  "),
    ).toEqual([]);
    expect(
      unexpectedlyFull,
      `EXPECTED_EMPTY claims these are empty and they are not — remove the entries:\n  ` +
        unexpectedlyFull.join("\n  "),
    ).toEqual([]);
  }, 120_000);

  it("seeds one chat widget a desk can show: the shop's site, its teams, a pre-chat form", async () => {
    const widgets = await prisma.helpdeskWidget.findMany();
    expect(widgets).toHaveLength(1);
    const [w] = widgets;
    expect(w!.isActive && w!.revokedAt === null, "the demo widget must be usable").toBe(true);
    // The two teams the demo seeds, by id, in their order.
    const teams = await prisma.department.findMany({
      where: { organizationId: w!.organizationId, key: { in: ["sales", "support"] } },
      orderBy: { sortOrder: "asc" },
      select: { id: true },
    });
    expect(teams).toHaveLength(2);
    expect(w!.departmentIds).toEqual(teams.map((t) => t.id));
    // On a reserved domain only (AC4): a demo embeds on no real site.
    expect(w!.allowedOrigins.length).toBeGreaterThan(0);
    for (const origin of w!.allowedOrigins) expect(new URL(origin).hostname).toMatch(/\.example$/);
    // The config the admin route would have admitted, closed schema and all.
    const validate = new Ajv({ allErrors: true, strict: false }).compile(widgetConfigSchema);
    expect(validate(w!.config), JSON.stringify(validate.errors)).toBe(true);
    const fields = (w!.config as { preChat?: { fields?: { type: string }[] } }).preChat?.fields;
    expect(fields?.map((f) => f.type)).toContain("department");
    expect(await prisma.helpdeskBan.count(), "a demo seeds no ban").toBe(0);
  });

  // Last in the file, because it empties the database the tests above describe.
  it("reproduces itself exactly from the same seed, and differs from another (AC3)", async () => {
    const first = await fingerprint();
    expect(first.length).toBeGreaterThan(0);

    await resetDatabase();
    await seedDemoInstance(prisma, { seed: 42, locale: "en" });
    expect(await fingerprint()).toBe(first);

    await resetDatabase();
    await seedDemoInstance(prisma, { seed: 43, locale: "en" });
    const other = await fingerprint();
    // A different seed must actually change the invented content — otherwise
    // the assertion above would pass for a generator that ignores the seed
    // entirely, which is the failure it exists to exclude.
    expect(other).not.toBe(first);
  }, 180_000);
});
