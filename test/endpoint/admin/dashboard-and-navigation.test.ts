import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { NavItemDefinition } from "../../../src/services/admin-nav/types.js";

/**
 * What an operator sees before they click anything (M30 T30.61, #630).
 *
 * The dashboard catalogue and the navigation tree are the same claim made
 * twice: **this is what you may do here**. `GET /admin/me` makes it a third
 * time as a capability list, and T30.52 held that one to what the guards
 * actually enforce. This bundle holds the other two to the same list.
 *
 * The existing integration tests are NOT duplicated here —
 * `test/integration/admin-navigation.test.ts` and `admin-dashboard-e2e.test.ts`
 * already cover ordering, ETag revalidation, fail-soft badges, preference
 * round-trips and the invalid-save refusals. What is added is the cross-surface
 * agreement, and the badge scoping the code asserts only in a comment.
 */

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { allNavGroups } = await import("../../../src/services/admin-nav/registry.js");
const { permissionGranted } = await import("../../../src/services/authz/catalog.js");
const { openCasesBadge, pendingDocumentsBadge } =
  await import("../../../src/services/admin-nav/engagement.nav.js");
const { bustFeatureStatesCache } = await import("../../../src/lib/cache/feature-flags-cache.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => resetDatabase());

const get = (path: string, cookie?: string) =>
  app.inject({ method: "GET", url: path, ...(cookie ? { headers: { cookie } } : {}) });

/**
 * item key → what it declares, from the registry.
 *
 * 🔴 The RESPONSE carries no condition: filtering happens server-side and the
 * client receives only what survived. So the cross-check has to map each key
 * back to what it required, or it can only observe that something came back.
 */
function itemsByKey(): Map<string, NavItemDefinition> {
  return new Map(allNavGroups().flatMap((group) => group.items.map((item) => [item.key, item])));
}

/** Every item key the caller actually received. */
function itemKeys(groups: { items?: { key: string }[] }[]): string[] {
  return groups.flatMap((g) => (g.items ?? []).map((i) => i.key));
}

describe("GET /admin/navigation/ — the sidebar, filtered by what the caller may do", () => {
  it("🔴 S1 — the sidebar shows exactly the items the caller's capability list earns", async () => {
    // The cross-surface half of AC 1, asserted in BOTH directions. T30.52
    // proved `GET /admin/me`'s list is honest about what the guards enforce;
    // this proves the sidebar is built from that same list rather than from a
    // second, drifting copy — and that nothing the list earns is hidden, which
    // is the half an operator never reports, because they cannot see it.
    const declared = itemsByKey();

    for (const seed of [["cases:manage"], ["orders:manage"], ["content:manage"]]) {
      const admin = await asAdmin(app, seed as never);
      const me = (await get("/admin/me", admin.cookie)).json();
      const claimed: string[] = me.capabilities;
      const grants: string[] = me.permissions;

      const groups = (await get("/admin/navigation/", admin.cookie)).json().groups ?? [];
      const shown = new Set(itemKeys(groups));
      expect(
        shown.size,
        `${seed[0]} saw an empty sidebar — the row proves nothing`,
      ).toBeGreaterThan(0);

      const offeredButNotEarned: string[] = [];
      const earnedButHidden: string[] = [];
      for (const [key, item] of declared) {
        const wanted = [item.permission ?? []].flat();
        const earned =
          (item.capability === null || claimed.includes(item.capability)) &&
          (wanted.length === 0 || wanted.some((each) => permissionGranted(grants, each))) &&
          (item.visibleTo?.({
            capabilities: new Set(claimed),
            grants,
            organizationId: "org_root",
          }) ??
            true);
        const needs = `${key} needs ${item.capability ?? wanted.join(" or ")}`;
        if (!earned && shown.has(key)) offeredButNotEarned.push(needs);
        if (earned && !shown.has(key)) earnedButHidden.push(needs);
      }

      expect(
        offeredButNotEarned,
        `the sidebar offered what the capability list does not grant:\n${offeredButNotEarned.join("\n")}`,
      ).toEqual([]);
      expect(
        earnedButHidden,
        `the capability list grants what the sidebar hides:\n${earnedButHidden.join("\n")}`,
      ).toEqual([]);
    }
  });

  it("🔴 S2 — the widget catalogue is filtered by the same list as the sidebar", async () => {
    const admin = await asAdmin(app, ["cases:manage"]);
    const claimed: string[] = (await get("/admin/me", admin.cookie)).json().capabilities;

    const widgets = (await get("/admin/dashboard/widgets", admin.cookie)).json().widgets ?? [];
    expect(widgets.length, "an empty catalogue proves nothing").toBeGreaterThan(0);

    const unearned = widgets
      .map((w: { capability?: string }) => w.capability ?? "")
      .filter((c: string) => c && !claimed.includes(c));
    expect(unearned, `the catalogue offered widgets the capability list does not grant`).toEqual(
      [],
    );
  });

  it("S3 401 — no cookie, and a garbage token", async () => {
    expect((await get("/admin/navigation/")).statusCode).toBe(401);
    expect((await get("/admin/navigation/", "access_token=not-a-real-token")).statusCode).toBe(401);
  });
});

describe("GET /admin/navigation/ — the badge counts beside each item", () => {
  /** A pending case document whose Case belongs to `organizationId`. */
  async function pendingDocumentIn(organizationId: string) {
    const rand = () => Math.random().toString(36).slice(2);
    const owner = await prisma.user.create({
      data: { email: `doc-owner-${rand()}@example.test`, role: "CUSTOMER" },
    });
    const type = await prisma.contentType.create({
      data: { key: `program-${rand()}`, name: "Program", kind: "COLLECTION" },
    });
    const theCase = await prisma.case.create({
      data: {
        userId: owner.id,
        organizationId,
        contentTypeId: type.id,
        trackingCode: `TRK-${rand()}`,
        status: "submitted",
        // `countOpenCases` requires it — an unsubmitted case is a draft the
        // operator has no queue for, so it is not on the badge.
        submittedAt: new Date(),
      },
    });
    const asset = await prisma.asset.create({
      data: {
        kind: "RAW",
        storageKey: `k-${rand()}`,
        mimeType: "application/pdf",
        sizeBytes: 10,
        originalName: "passport.pdf",
        checksum: `sum-${rand()}`,
        isPrivate: true,
      },
    });
    return prisma.caseDocument.create({
      data: { userId: owner.id, caseId: theCase.id, type: "passport", assetId: asset.id },
    });
  }

  it("S4 — the pending-documents badge counts the caller's organisation (#806)", async () => {
    // AC 4. The code asserts the invariant only in a comment: "a resolver only
    // ever runs for an item the acting admin already passed the capability
    // filter for, so a badge can't leak a count the admin isn't allowed to see."
    //
    // Capability is not the only boundary. `CaseDocument` is organisation-scoped
    // through its Case, and `countPendingDocuments()` took no organisation and
    // applied no filter — so one tenant was handed a number made of another's
    // work. `cases.open` one item over takes the organisation, and is the
    // control that keeps this scenario from being about the fixture.
    //
    // 🔴 Asserted against the RESOLVERS, not the nav response. Badges are cached
    // per `${organizationId}:${key}` for 30 seconds and the cache is not reset
    // between tests the way the database is, so the HTTP number depends on
    // which scenarios ran before it — this assertion first passed alone and
    // failed in sequence, reading a zero cached before the fixture existed.
    const admin = await asAdmin(app, ["cases:manage"]);
    const stranger = await prisma.organization.create({
      data: { key: `stranger-${Math.random().toString(36).slice(2)}`, name: "Stranger" },
    });
    const mine = (await get("/admin/me", admin.cookie)).json().organization.id;

    await pendingDocumentIn(mine);
    await pendingDocumentIn(stranger.id);
    await pendingDocumentIn(stranger.id);

    // Three pending documents across two organisations; one of them is ours.
    expect(await prisma.caseDocument.count({ where: { status: "pending" } })).toBe(3);

    // The control: scoped, and it says one.
    expect(await openCasesBadge.count(mine)).toBe(1);
    // And the badge now agrees with the list the item links to.
    expect(await pendingDocumentsBadge.count(mine)).toBe(1);

    // The other direction, without which a resolver that always answered 1 —
    // or 0 — would satisfy everything above: the stranger's own badge is 2.
    expect(await pendingDocumentsBadge.count(stranger.id)).toBe(2);
  });

  it("S5 — the sidebar still carries a badge for the item, whatever its number", async () => {
    // The endpoint-level half: the badge reaches the response at all. The
    // VALUE is asserted above, away from the cache.
    const admin = await asAdmin(app, ["cases:manage"]);
    const groups = (await get("/admin/navigation/", admin.cookie)).json().groups as {
      items: { key: string; badge?: number }[];
    }[];
    const item = groups.flatMap((g) => g.items).find((i) => i.key === "engagement.case_documents");
    expect(item, "the item itself is missing from the sidebar").toBeDefined();
    expect(typeof item?.badge).toBe("number");
  });
});

describe("GET /admin/dashboard/widgets — the catalogue, and what a disabled feature removes", () => {
  /**
   * 🔴 The flag MAP is cached for 30 seconds and only the service's own write
   * path busts it, so a raw upsert lands underneath the cache and the next read
   * still sees the old value. Written without the bust first, and the widget
   * stayed in the catalogue after its feature was turned off — which reads
   * exactly like the defect AC 2 is looking for.
   */
  const setFeature = async (key: string, enabled: boolean) => {
    await prisma.featureFlag.upsert({
      where: { key },
      update: { enabled },
      create: { key, enabled },
    });
    await bustFeatureStatesCache();
  };

  const catalogue = async (cookie: string) =>
    ((await get("/admin/dashboard/widgets", cookie)).json().widgets ?? []) as { key: string }[];

  it("🔴 S6 — a widget of a disabled feature leaves the catalogue AND 404s on direct read", async () => {
    // AC 2. Both halves matter and they fail differently: a catalogue that
    // still lists it sends an operator to a tile that cannot load, and a direct
    // read that still answers serves data the instance has turned off.
    const admin = await asAdmin(app, ["cases:manage"]);
    const WIDGET = "cases.open"; // declared `feature: "cases"`, `capability: "cases:manage"`

    await setFeature("cases", true);
    expect(
      (await catalogue(admin.cookie)).map((w) => w.key),
      "the widget is absent while its feature is ON — the row proves nothing",
    ).toContain(WIDGET);
    expect((await get(`/admin/dashboard/widgets/${WIDGET}`, admin.cookie)).statusCode).toBe(200);

    await setFeature("cases", false);
    expect((await catalogue(admin.cookie)).map((w) => w.key)).not.toContain(WIDGET);

    // 🔴 Inverted by #807. `resolveSingleWidget` checked existence and
    // capability and never looked at `def.feature`, so the card's own refresh
    // button kept serving a tile the instance had switched off (this line read
    // 200). It now answers exactly as a key that never existed — body and all —
    // because a 403 would confirm the widget is there.
    const direct = await get(`/admin/dashboard/widgets/${WIDGET}`, admin.cookie);
    const neverExisted = await get("/admin/dashboard/widgets/no.such.widget", admin.cookie);
    expect(direct.statusCode).toBe(404);
    expect(direct.json().error.code).toBe(neverExisted.json().error.code);
  });

  it("🔴 S6b — the catalogue and the direct read agree, widget by widget, with one feature toggled (#807)", async () => {
    // AC 2. Every widget of every feature, both states, in one test — so the
    // two doors cannot drift apart again. A superuser, so the capability filter
    // leaves nothing out and every difference is the feature's doing.
    const admin = await asAdmin(app);
    const all = (await catalogue(admin.cookie)).map((w) => w.key);
    const ofCases = all.filter((key) => key.startsWith("cases."));
    expect(
      ofCases.length,
      "no cases widget in the catalogue — the row proves nothing",
    ).toBeGreaterThan(0);

    for (const enabled of [false, true]) {
      await setFeature("cases", enabled);
      const listed = new Set((await catalogue(admin.cookie)).map((w) => w.key));
      const disagreements: string[] = [];
      for (const key of all) {
        const direct = (await get(`/admin/dashboard/widgets/${key}`, admin.cookie)).statusCode;
        if (listed.has(key) !== (direct === 200))
          disagreements.push(`${key}: listed=${listed.has(key)} direct=${direct}`);
      }
      expect(disagreements, `cases ${enabled ? "on" : "off"}`).toEqual([]);
      for (const key of ofCases) expect(listed.has(key)).toBe(enabled);
    }
  });

  it("🔴 S6c — a saved layout naming a now-disabled widget still loads the rest, and gets it back (#807 AC 4)", async () => {
    const admin = await asAdmin(app, ["cases:manage", "orders:manage"]);
    const saved = await app.inject({
      method: "PUT",
      url: "/admin/dashboard/layout",
      headers: { cookie: admin.cookie },
      payload: {
        widgets: [
          { widgetKey: "cases.open", size: "S" },
          { widgetKey: "orders.by_status", size: "S" },
        ],
      },
    });
    expect(saved.statusCode, saved.body).toBe(200);

    await setFeature("cases", false);
    const off = await get("/admin/dashboard/", admin.cookie);
    expect(off.statusCode).toBe(200);
    expect((off.json().widgets as { key: string }[]).map((w) => w.key)).toEqual([
      "orders.by_status",
    ]);

    // The stored row was left alone, so the tile comes back where it was put.
    await setFeature("cases", true);
    const on = await get("/admin/dashboard/", admin.cookie);
    expect((on.json().widgets as { key: string }[]).map((w) => w.key)).toEqual([
      "cases.open",
      "orders.by_status",
    ]);
  });

  it("S7 404 — a widget key that does not exist", async () => {
    const admin = await asAdmin(app, ["orders:manage"]);
    expect((await get("/admin/dashboard/widgets/no.such.widget", admin.cookie)).statusCode).toBe(
      404,
    );
  });

  it("S8 401 — no cookie, and a garbage token", async () => {
    expect((await get("/admin/dashboard/widgets")).statusCode).toBe(401);
    expect(
      (await get("/admin/dashboard/widgets", "access_token=not-a-real-token")).statusCode,
    ).toBe(401);
  });
});

describe("PUT /admin/dashboard/layout — saving an arrangement that will still load", () => {
  const put = (cookie: string | undefined, widgets: unknown[]) =>
    app.inject({
      method: "PUT",
      url: "/admin/dashboard/layout",
      ...(cookie ? { headers: { cookie } } : {}),
      payload: { widgets },
    });

  it("S9 200 round-trip — the saved arrangement comes back on the next read", async () => {
    const admin = await asAdmin(app, ["cases:manage"]);

    const res = await put(admin.cookie, [
      { widgetKey: "cases.open", size: "S", title: "My cases" },
    ]);
    expect(res.statusCode).toBe(200);

    const saved = (await get("/admin/dashboard/", admin.cookie)).json().widgets as {
      key: string;
      title: string | null;
    }[];
    expect(saved.map((w) => w.key)).toContain("cases.open");
    expect(saved.find((w) => w.key === "cases.open")?.title).toBe("My cases");
  });

  it("🔴 S9b — TEN concurrent saves all answer 2xx, and one of them is stored whole (#808)", async () => {
    // AC 1. `replaceLayoutForAdmin` was a transactional delete-then-insert, and
    // a transaction makes each save atomic without making two of them
    // serialisable: under READ COMMITTED both see the other's rows as absent,
    // both delete, and the second insert violates `(adminId, widgetKey)`. The
    // bench measured **33.7%** 2xx at ten connections and refused to write a
    // record.
    //
    // 🔴 The second assertion is the one that matters, and it is not "the rows
    // are there". A save that half-landed would leave a MIX of two submitted
    // arrangements — which still returns 200, still has rows, and is an
    // arrangement the operator never asked for. So the stored layout is
    // compared against the submitted ones as a whole.
    const admin = await asAdmin(app, ["cases:manage"]);
    const layouts = Array.from({ length: 10 }, (_, i) => [
      { widgetKey: "cases.open", size: "S", title: `L${i}` },
      ...(i % 2 === 0 ? [{ widgetKey: "cases.pending_docs", size: "S", title: `L${i}` }] : []),
    ]);

    const results = await Promise.all(layouts.map((widgets) => put(admin.cookie, widgets)));
    expect(
      results.map((r) => r.statusCode).filter((c) => c !== 200),
      "every concurrent save must answer 2xx — a 500 leaves the operator unsure whether it saved",
    ).toEqual([]);

    const stored = await prisma.dashboardWidget.findMany({
      where: { admin: { email: admin.user.email } },
      orderBy: { sortOrder: "asc" },
      select: { widgetKey: true, title: true, sortOrder: true },
    });
    const shape = stored.map((w) => `${w.sortOrder}:${w.widgetKey}:${w.title}`).join("|");
    const submitted = layouts.map((widgets) =>
      widgets.map((w, i) => `${i}:${w.widgetKey}:${w.title}`).join("|"),
    );
    expect(
      submitted,
      `the stored layout is not any of the submitted ones in full — a partial mix: ${shape}`,
    ).toContain(shape);
  });

  it("🔴 S9c — one admin's save does NOT wait on another's lock (#808 AC 3)", async () => {
    // 🔴 THIS SHAPE EXISTS BECAUSE THE OBVIOUS TEST CANNOT SEE THE DEFECT.
    //
    // The first version of AC 3 fired ten saves from two admins and asserted
    // every answer was correct and neither reached the other's rows. It passed.
    // It also passed with the lock re-keyed to a CONSTANT — a single global
    // lock serialising every admin on the instance — because a global lock
    // produces exactly the same correct answers, just slower. Correctness
    // cannot distinguish "keyed per admin" from "keyed on nothing".
    //
    // So this asserts the thing that differs: whether B WAITS. A's key is held
    // open by a transaction of this test's own, and B's save has to complete
    // while it is held. Under a global lock B blocks until the gate is
    // released and this times out instead of returning.
    const one = await asAdmin(app, ["cases:manage"]);
    const two = await asAdmin(app, ["cases:manage"]);

    let held = false;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const holder = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`dashboard:${one.id}`}))`;
      held = true;
      await gate;
    });
    while (!held) await new Promise((resolve) => setImmediate(resolve));

    // B, while A's key is held by somebody else.
    const free = await put(two.cookie, [{ widgetKey: "cases.open", size: "S", title: "two" }]);
    expect(free.statusCode, "a save by another admin must not wait on this key").toBe(200);

    // …and the counter-check, which is what proves the lock is real at all: A's
    // OWN save is still waiting, because it wants the key this test is holding.
    let aFinished = false;
    const blocked = put(one.cookie, [{ widgetKey: "cases.open", size: "S", title: "one" }]).then(
      (r) => {
        aFinished = true;
        return r;
      },
    );
    await waitForABlockedSession();
    expect(aFinished, "the same admin's save must wait on the key").toBe(false);

    release();
    await holder;
    expect((await blocked).statusCode).toBe(200);
  });

  /** Resolves once some session in THIS worker's database is waiting on a lock. */
  async function waitForABlockedSession(): Promise<void> {
    for (let attempt = 0; attempt < 400; attempt += 1) {
      const [row] = await prisma.$queryRaw<{ blocked: number }[]>`
        SELECT count(*)::int AS blocked
          FROM pg_stat_activity
         WHERE datname = current_database()
           AND cardinality(pg_blocking_pids(pid)) > 0
      `;
      if ((row?.blocked ?? 0) > 0) return;
      await new Promise((resolve) => setImmediate(resolve));
    }
    throw new Error("no session ever blocked — the lock is not being taken");
  }

  it("S9d — two admins' arrangements stay their own (#808 AC 3)", async () => {
    // The correctness half, kept separate from the waiting half above so that
    // neither is mistaken for the other.
    const one = await asAdmin(app, ["cases:manage"]);
    const two = await asAdmin(app, ["cases:manage"]);

    const results = await Promise.all([
      ...Array.from({ length: 5 }, () =>
        put(one.cookie, [{ widgetKey: "cases.open", size: "S", title: "one" }]),
      ),
      ...Array.from({ length: 5 }, () =>
        put(two.cookie, [{ widgetKey: "cases.pending_docs", size: "M", title: "two" }]),
      ),
    ]);
    expect(results.map((r) => r.statusCode).filter((c) => c !== 200)).toEqual([]);

    // Each admin has their OWN arrangement — neither save reached the other.
    const rows = await prisma.dashboardWidget.findMany({
      where: { admin: { email: { in: [one.user.email!, two.user.email!] } } },
      select: { title: true, widgetKey: true },
    });
    expect(rows.filter((r) => r.title === "one").map((r) => r.widgetKey)).toEqual(["cases.open"]);
    expect(rows.filter((r) => r.title === "two").map((r) => r.widgetKey)).toEqual([
      "cases.pending_docs",
    ]);
  });

  it("🔴 S10 — a layout naming an unknown or unpermitted widget is refused, not persisted", async () => {
    // AC 3. The point is not the status code: a layout that saves a key it
    // cannot resolve is a dashboard that 404s a tile on every load, and the
    // operator has no way to tell which of their cards is the broken one.
    const admin = await asAdmin(app, ["cases:manage"]);
    await put(admin.cookie, [{ widgetKey: "cases.open", size: "S" }]);

    const unknown = await put(admin.cookie, [{ widgetKey: "no.such.widget", size: "S" }]);
    // `orders.by_status`, not `commerce.wallet` as this read before #807: the
    // `wallet` feature is off by default, and a widget whose feature is off is
    // now refused as UNKNOWN before its capability is asked — so the wallet
    // tile stopped being an example of "unpermitted" at all.
    const unpermitted = await put(admin.cookie, [{ widgetKey: "orders.by_status", size: "S" }]);

    // 422 since #932, not the 400 this pinned before: `widgetKey` is a word in
    // the BODY, so the refusal names `widgets` in `details.fields` and the
    // panel can mark the card. The same message key is still a 404 on
    // `GET /admin/dashboard/widgets/{key}`, where the path addresses the widget
    // — `named-reference-refusals.test.ts` holds both sides.
    expect(unknown.statusCode).toBe(422);
    expect(unknown.json().error.details?.fields).toHaveProperty("widgets");
    // Unchanged, and the contrast is the point: "I do not know that word" and
    // "you may not use that one" are different answers to different questions.
    expect(unpermitted.statusCode).toBe(403);
    // The refusal left the previous arrangement intact — a rejected save that
    // had already replaced the layout would cost the operator their dashboard.
    const saved = (await get("/admin/dashboard/", admin.cookie)).json().widgets as {
      key: string;
    }[];
    expect(saved.map((w) => w.key)).toEqual(["cases.open"]);
  });

  it("S11 400 — a size the widget does not declare, and a duplicate key", async () => {
    const admin = await asAdmin(app, ["cases:manage"]);

    const badSize = await put(admin.cookie, [{ widgetKey: "cases.open", size: "XL" }]);
    const duplicate = await put(admin.cookie, [
      { widgetKey: "cases.open", size: "S" },
      { widgetKey: "cases.open", size: "S" },
    ]);

    expect([400, 422]).toContain(badSize.statusCode);
    expect(duplicate.statusCode).toBe(400);
  });

  it("🔴 S12 — a widget whose feature was switched off is refused as UNKNOWN on save (#807)", async () => {
    // The same gap as the direct read, one layer over: `validateItem` checked
    // existence, capability and size, and never looked at `def.feature` — this
    // line read 200. It is now the unknown-widget refusal, word for word, not
    // the 403 of an unpermitted one: the widget does not exist on this instance.
    const admin = await asAdmin(app, ["cases:manage"]);
    await prisma.featureFlag.upsert({
      where: { key: "cases" },
      update: { enabled: false },
      create: { key: "cases", enabled: false },
    });
    await bustFeatureStatesCache();

    const off = await put(admin.cookie, [{ widgetKey: "cases.open", size: "S" }]);
    const unknown = await put(admin.cookie, [{ widgetKey: "no.such.widget", size: "S" }]);
    expect(off.statusCode).toBe(422);
    expect(off.json().error.code).toBe(unknown.json().error.code);
    expect(off.json().error.details?.fields).toHaveProperty("widgets");
  });

  it("S13 401 — no cookie, and a garbage token", async () => {
    expect((await put(undefined, [])).statusCode).toBe(401);
    expect((await put("access_token=not-a-real-token", [])).statusCode).toBe(401);
  });
});
