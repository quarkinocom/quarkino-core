import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asGuest, asUser } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { recordTimelineNode } = await import("../../../src/services/timeline/timeline.service.js");
const { withRequestContext } = await import("../../../src/lib/request-context.js");

/**
 * T30.75 — a record's timeline, endpoint QA.
 *
 * `timeline.test.ts` (M37 T37.2) owns the feature's own criteria: the declared
 * vocabulary, the adapter, the merge order, the two 409s and the read gate.
 * This file owns the status classes that file does not reach — the unauthenticated
 * and non-admin callers, the query bounds, the negotiated locale, the response's
 * PII surface, and the anti-probe ordering — and it is where AC 5 is asserted.
 *
 * 🔴 Three scenarios here are skipped against filed defects rather than written
 * until they pass. Each names its issue; none of them is a test that could be
 * made green without changing product behaviour.
 */

describe("GET /admin/timeline/{targetType}/{targetId} — reading a record's timeline", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  /**
   * 🔴 `asAdminWithCapability`, NOT `asAdmin`. `asAdmin` resolves a capability
   * list to the least-privileged SYSTEM role that grants it, and that role holds
   * whatever else it happens to hold — which is how a refusal test comes back 200
   * and reads as a defect.
   */
  const orderAdmin = () => asAdminWithCapability(app, ["orders:manage"]);
  const contentAdmin = () => asAdminWithCapability(app, ["content:manage"]);

  const makeOrder = (number: string) =>
    prisma.order.create({
      data: {
        orderNumber: number,
        email: `${number}@example.com`,
        subtotalCents: 100,
        totalCents: 100,
        netCents: 82,
        vatCents: 18,
        stateKey: "paid",
      },
    });

  const get = (cookie: string | undefined, path: string) =>
    app.inject({ method: "GET", url: path, headers: cookie ? { cookie } : {} });

  // ---------------------------------------------------------------------------
  // unauth / forbidden — who may ask at all.
  // ---------------------------------------------------------------------------

  it("refuses an unauthenticated caller", async () => {
    const order = await makeOrder("ORD-U1");
    expectError(await get(asGuest().cookie, `/admin/timeline/order/${order.id}`), 401);
  });

  it("refuses a signed-in customer, who is not an admin at all", async () => {
    const order = await makeOrder("ORD-U2");
    const customer = await asUser(app);
    expectError(await get(customer.cookie, `/admin/timeline/order/${order.id}`), 403);
  });

  // ---------------------------------------------------------------------------
  // notfound, and the ordering that stops it being a probe.
  // ---------------------------------------------------------------------------

  it("answers 404 for a record that does not exist", async () => {
    const admin = await orderAdmin();
    const res = await get(admin.cookie, "/admin/timeline/order/no-such-order");
    expectError(res, 404, "NOT_FOUND");
  });

  /**
   * 🔴 The refusal comes BEFORE the lookup, so the answer does not depend on
   * whether the record exists. An operator without `orders:manage` gets the same
   * 403 either way, and cannot use this endpoint to learn which order ids are
   * real.
   *
   * Sabotage: swapping `assertMayRead` and `assertTargetVisible` in
   * `readTimeline` turns the second half of this test into a 404 and it fails.
   */
  it("refuses on rights before it looks, so it cannot be used to probe for ids", async () => {
    const editor = await contentAdmin();
    const real = await makeOrder("ORD-U3");

    const existing = await get(editor.cookie, `/admin/timeline/order/${real.id}`);
    const missing = await get(editor.cookie, "/admin/timeline/order/definitely-not-an-order");

    expectError(existing, 403, "FORBIDDEN");
    expectError(missing, 403, "FORBIDDEN");
    expect(missing.statusCode).toBe(existing.statusCode);
  });

  // ---------------------------------------------------------------------------
  // validation — the query bounds the schema declares.
  // ---------------------------------------------------------------------------

  it.each([
    ["a page size above the maximum", "pageSize=101"],
    ["a page size below the minimum", "pageSize=0"],
    ["a page index below the minimum", "page=0"],
    ["a page index that is not a number", "page=abc"],
    ["a query key nobody declared", "bogus=1"],
  ])("refuses %s", async (_label, query) => {
    const admin = await orderAdmin();
    const order = await makeOrder(`ORD-V-${query.replace(/[^a-z0-9]/gi, "")}`);
    const res = await get(admin.cookie, `/admin/timeline/order/${order.id}?${query}`);
    expectError(res, 400, "REQUEST_VALIDATION");
  });

  // ---------------------------------------------------------------------------
  // list — the page window over a merged source.
  // ---------------------------------------------------------------------------

  it("pages a merged timeline without repeating or dropping a node", async () => {
    const admin = await orderAdmin();
    const order = await makeOrder("ORD-L1");
    for (const type of ["packed", "shipped", "delivered"]) {
      await prisma.timelineNode.create({
        data: {
          targetType: "order",
          targetId: order.id,
          kind: "fulfilment",
          type,
          actorId: "system",
          actorKind: "SYSTEM",
        },
      });
    }

    const first = await get(admin.cookie, `/admin/timeline/order/${order.id}?pageSize=2&page=1`);
    const second = await get(admin.cookie, `/admin/timeline/order/${order.id}?pageSize=2&page=2`);

    const ids = (res: { json: () => unknown }) =>
      (res.json() as { nodes: { id: string }[] }).nodes.map((n) => n.id);
    const page1 = ids(first);
    const page2 = ids(second);

    expect(page1).toHaveLength(2);
    expect(page2).toHaveLength(1);
    // The union is the whole timeline and the intersection is empty: a window
    // that double-counted would satisfy the lengths and fail this.
    expect(new Set([...page1, ...page2]).size).toBe(3);
    expect((first.json() as { total: number }).total).toBe(3);
  });

  it("serves a node's payload, rather than emptying it on the wire (#949)", async () => {
    // 🔴 Found by the hollow-response rule, not by an issue. `payload` carried
    // the same union `type` array #949 reports on the audit log and the support
    // visit — six words that declare every JSON type and let fast-json-stringify
    // write none of them for an object. A fulfilment node's payload is the
    // tracking number, the courier, the quantity; every one of them arrived as
    // `{}` while the column held the answer.
    const admin = await orderAdmin();
    const order = await makeOrder("ORD-P1");
    await prisma.timelineNode.create({
      data: {
        targetType: "order",
        targetId: order.id,
        kind: "fulfilment",
        type: "shipped",
        actorId: "system",
        actorKind: "SYSTEM",
        payload: { carrier: "post", trackingCode: "RR123456789IR", pieces: 2 },
      },
    });

    const res = await get(admin.cookie, `/admin/timeline/order/${order.id}`);
    expect(res.statusCode).toBe(200);
    // The CONTENTS, not the key: `payload: {}` has the key.
    expect((res.json() as { nodes: { payload: unknown }[] }).nodes[0]!.payload).toEqual({
      carrier: "post",
      trackingCode: "RR123456789IR",
      pieces: 2,
    });
  });

  // ---------------------------------------------------------------------------
  // 🔴 locale — the label is resolved, not stored.
  // ---------------------------------------------------------------------------

  /**
   * 🔴 A node's label comes from the catalogue at read time, so the same row
   * reads differently for two operators. Asserting BOTH directions is the point:
   * a test that only asserted the Farsi string would still pass if the endpoint
   * ignored the parameter and the catalogue happened to be Farsi.
   *
   * Sabotage: ignoring the `locale` query parameter leaves both reads English
   * and the Farsi half fails.
   */
  it("resolves a node's label in the requested locale, and differently per locale", async () => {
    const admin = await orderAdmin();
    const order = await makeOrder("ORD-I18N");
    await prisma.timelineNode.create({
      data: {
        targetType: "order",
        targetId: order.id,
        kind: "fulfilment",
        type: "packed",
        actorId: "system",
        actorKind: "SYSTEM",
      },
    });

    const labels = async (query: string) => {
      const res = await get(admin.cookie, `/admin/timeline/order/${order.id}${query}`);
      expect(res.statusCode).toBe(200);
      return (res.json() as { nodes: { label: string }[] }).nodes.map((n) => n.label);
    };

    const english = await labels("");
    const farsi = await labels("?locale=fa");

    expect(english).toEqual(["Packed"]);
    expect(farsi).toEqual(["بسته‌بندی شد"]);
    expect(farsi).not.toEqual(english);
  });

  // ---------------------------------------------------------------------------
  // 🔴 pii — what the actor object is allowed to carry.
  // ---------------------------------------------------------------------------

  /**
   * 🔴 The actor object is the only place a person appears in this response, and
   * `displayName` is deliberately allowed to be the email's LOCAL part for an
   * account with no name. So the assertion is about the key set, not about a
   * substring: asserting "the address is absent" would pass on a body that
   * carried `jsmith` out of `jsmith@example.com`.
   *
   * 🔴 Which layer actually guards this was measured, not assumed — see the
   * scenario document. The mapper is NOT the guard; `actorSchema`'s
   * `additionalProperties: false` is.
   */
  it("exposes exactly the four declared actor fields, and no account contact detail", async () => {
    const admin = await orderAdmin();
    const order = await makeOrder("ORD-PII");
    await withRequestContext({ actor: { id: admin.id, kind: "ADMIN" } }, () =>
      recordTimelineNode(prisma, "order", order.id, { kind: "note", type: "recorded" }),
    );

    const res = await get(admin.cookie, `/admin/timeline/order/${order.id}`);
    const body = res.json() as { nodes: { actor: Record<string, unknown> | null }[] };
    const actor = body.nodes[0]!.actor!;

    expect(Object.keys(actor).sort()).toEqual(["avatarUrl", "deleted", "displayName", "id"]);
    // The whole address, never. The local part is the documented fallback.
    expect(res.body).not.toContain("@");
  });

  /**
   * T30.75 AC 3 asks that a node written with no request in scope carry the
   * system sentinel. It always did — in the database. This asserts it through
   * the endpoint, which is the half a client can see, and which is where #1049
   * lived: the field was dropped from the response, so the sentinel hydrated to
   * the ERASED-ACCOUNT tombstone and every panel rendering an automated step
   * showed "Deleted account" for work no person ever did.
   */
  it("distinguishes a system-written node from one by an erased account (AC 3, #1049)", async () => {
    const admin = await orderAdmin();
    const order = await makeOrder("ORD-SYS");
    await recordTimelineNode(prisma, "order", order.id, { kind: "note", type: "recorded" });

    const res = await get(admin.cookie, `/admin/timeline/order/${order.id}`);
    const node = (
      res.json() as {
        nodes: { actorKind: string | null; actorId: string | null; actor: unknown }[];
      }
    ).nodes[0]!;

    expect(node.actorKind, "the kind is what a client renders it from").toBe("SYSTEM");
    // Not a tombstone, and not a tombstone with `deleted: false` either — the
    // sentinel is not an account, so there is no actor to describe. `deleted`
    // keeps its documented meaning: the account has been ERASED.
    expect(node.actor).toBeNull();
    expect(node.actorId, "the sentinel itself is still carried faithfully").toBe("system");
    // …and the erasure wording is nowhere in the body.
    expect(res.body).not.toContain("Deleted account");
  });
});

describe("POST /admin/timeline/nodes/{nodeId}/confirm — attesting to a node", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  const orderAdmin = () => asAdminWithCapability(app, ["orders:manage"]);
  const contentAdmin = () => asAdminWithCapability(app, ["content:manage"]);

  const makeOrder = (number: string) =>
    prisma.order.create({
      data: {
        orderNumber: number,
        email: `${number}@example.com`,
        subtotalCents: 100,
        totalCents: 100,
        netCents: 82,
        vatCents: 18,
        stateKey: "paid",
      },
    });

  const confirm = (cookie: string | undefined, nodeId: string) =>
    app.inject({
      method: "POST",
      url: `/admin/timeline/nodes/${nodeId}/confirm`,
      headers: cookie ? { cookie } : {},
    });

  async function confirmableOrderNode(number: string) {
    const order = await makeOrder(number);
    const node = await prisma.timelineNode.create({
      data: {
        targetType: "order",
        targetId: order.id,
        kind: "fulfilment",
        type: "packed",
        actorId: "system",
        actorKind: "SYSTEM",
      },
    });
    return { order, node };
  }

  it("refuses an unauthenticated caller", async () => {
    const { node } = await confirmableOrderNode("ORD-C-U1");
    expectError(await confirm(asGuest().cookie, node.id), 401);
  });

  it("answers 404 for a node that does not exist", async () => {
    const admin = await orderAdmin();
    expectError(await confirm(admin.cookie, "no-such-node"), 404, "NOT_FOUND");
  });

  /**
   * 🔴 The attestation is readable afterwards, not just stored.
   *
   * `timeline.test.ts` asserts the confirmation against the row. This asserts it
   * against the endpoint a panel would call next: the node comes back confirmed,
   * naming who, with the actor hydrated. A write that persisted correctly and
   * did not surface would pass there and fail here.
   *
   * Sabotage: dropping `confirmedBy` from the read hydration fails this and
   * nothing in `timeline.test.ts`.
   */
  it("reports the attestation on the next read, naming who made it", async () => {
    const admin = await orderAdmin();
    const { order, node } = await confirmableOrderNode("ORD-C-RT");

    const res = await confirm(admin.cookie, node.id);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ confirmedById: admin.id });

    const read = await app.inject({
      method: "GET",
      url: `/admin/timeline/order/${order.id}`,
      headers: { cookie: admin.cookie },
    });
    const confirmed = (
      read.json() as {
        nodes: {
          id: string;
          confirmable: boolean;
          confirmedAt: string | null;
          confirmedById: string | null;
          confirmedBy: { id: string; deleted: boolean } | null;
        }[];
      }
    ).nodes.find((n) => n.id === node.id)!;

    expect(confirmed.confirmable).toBe(true);
    expect(confirmed.confirmedAt).not.toBeNull();
    expect(confirmed.confirmedById).toBe(admin.id);
    expect(confirmed.confirmedBy).toMatchObject({ id: admin.id, deleted: false });
  });

  /**
   * The node id is resolved before the caller's rights are checked, because the
   * node is what says which capability governs it. So an admin with no rights
   * over orders can tell an existing node id from an invented one — 403 against
   * 404 — while the read endpoint refuses first and gives the same answer either
   * way.
   *
   * Asserted as it behaves, with #1050 filed, so a change in either direction is
   * visible instead of silent. Node ids are cuids, so there is nothing to
   * enumerate; the issue is the asymmetry, not the exposure.
   */
  it("resolves the node before the caller's rights, unlike the read endpoint (#1050)", async () => {
    const editor = await contentAdmin();
    const { node } = await confirmableOrderNode("ORD-C-OR");

    expectError(await confirm(editor.cookie, node.id), 403, "FORBIDDEN");
    expectError(await confirm(editor.cookie, "invented-node-id"), 404, "NOT_FOUND");
  });

  /**
   * T30.75 AC 5's first clause, live at last (#1048).
   *
   * It was skipped for one reason: the actor did not exist. The read gate is
   * literal membership of a capability, it named `orders:manage`, and
   * `orders:manage` grants `orders.process` — the confirm permission — while
   * nothing else did. The set of actors that pass the read gate and fail the
   * confirm gate was EMPTY, so the gate at `timeline.service.ts` could only
   * refuse callers `assertMayRead` had refused eleven lines earlier.
   *
   * Wave 2 minted `orders:author` — `MANAGE_NOT_PROCESS` on `orders`, the
   * `stocktake:manage` / `stocktake_review:manage` shape — and named it beside
   * `orders:manage` in the target's `readCapabilities`. Both halves were
   * needed: the narrow capability alone still would not have got past a gate
   * that reads the set by literal membership.
   *
   * 🔴 The actor below holds a REAL grant that reaches the timeline, which is
   * what makes the 403 mean something. `timeline.test.ts:271` looks like this
   * assertion and is not — its actor holds `content:manage` and no order rights
   * at all, so it is refused by the READ gate and proves "no rights →
   * refused", which is #1069's complaint in a different file.
   */
  it("refuses an operator who may read the timeline but not attest to it (AC 5, #1048)", async () => {
    const reader = await asAdminWithCapability(app, ["orders:author"]);
    const { order, node } = await confirmableOrderNode("ORD-C-AC5");

    const read = await app.inject({
      method: "GET",
      url: `/admin/timeline/order/${order.id}`,
      headers: { cookie: reader.cookie },
    });
    expect(read.statusCode).toBe(200);

    expectError(await confirm(reader.cookie, node.id), 403, "FORBIDDEN");
    const stored = await prisma.timelineNode.findUnique({ where: { id: node.id } });
    expect(stored?.confirmedAt).toBeNull();
  });

  /**
   * #1047 — no admin in the system could confirm an `entry` node.
   *
   * The registry gated it on `content_types.publish`, which the catalog does
   * not declare (`content_types` has no `publish` verb) and which no capability
   * could ever grant, since `expandAlias` intersects with what a resource
   * declares. Measured before the fix: `super_admin` read the node as
   * `confirmable: true` and was refused 403 confirming it.
   */
  it("lets a content operator attest to an entry review (#1047)", async () => {
    const admin = await asAdmin(app);
    const type = await prisma.contentType.create({
      data: { key: "article", name: "Article", kind: "COLLECTION" },
    });
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "A piece",
        slug: "a-piece",
        urlEncode: "abc123",
        data: {},
      },
    });
    const node = await prisma.timelineNode.create({
      data: {
        targetType: "entry",
        targetId: entry.id,
        kind: "review",
        type: "approved",
        actorId: "system",
        actorKind: "SYSTEM",
      },
    });

    const res = await confirm(admin.cookie, node.id);

    expect(res.statusCode).toBe(200);
    const stored = await prisma.timelineNode.findUnique({ where: { id: node.id } });
    expect(stored?.confirmedById).toBe(admin.id);
  });

  /**
   * The registry guard that would have caught the above at boot rather than as
   * a 403 nobody can explain (#1047).
   *
   * `assertDeclaredPermissions` exists for exactly this and runs only over the
   * permissions the ROUTES declare, so the timeline registry sat outside it and
   * `confirmPermission` is typed `string`. This is the assertion that stops a
   * fourth target type shipping the same way; `_meta/stored-authz-strings`
   * makes the same check over every registry that holds one.
   */
  it("declares a confirm permission the catalog knows, for every target (#1047)", async () => {
    const { TIMELINE_TARGETS } = await import("../../../src/services/timeline/registry.js");
    const { isDeclaredPermission } = await import("../../../src/services/authz/catalog.js");

    const undeclared = Object.entries(TIMELINE_TARGETS)
      .filter(([, def]) => !isDeclaredPermission(def.confirmPermission))
      .map(([target, def]) => `${target} → ${def.confirmPermission}`);

    expect(undeclared, "a confirm permission no capability can ever grant").toEqual([]);
  });

  /**
   * The other half of the same question, and the one #1048 is (#1048).
   *
   * #1047 asked whether the confirm permission can be reached. This asks
   * whether it can be WITHHELD from somebody who may read — which is the
   * separation `TimelineTargetDefinition` declares deliberate in its own
   * doc-comment: "confirming is a claim of responsibility, not a side effect of
   * being able to look".
   *
   * For `order` and `case` it was exactly a side effect. The read gate is
   * literal membership of `orders:manage`, and `orders:manage` grants
   * `orders.process`, which IS the confirm permission — so the confirm check
   * could only refuse a caller `assertMayRead` had refused eleven lines
   * earlier. An empty refusal set, and no test could witness the difference
   * because no actor existed on the far side of it.
   *
   * 🔴 The same substitution as #1061 and #1073: a check that a right is
   * REACHABLE standing in for a check that a separation is REAL.
   */
  it("🔴 someone can read a timeline without being able to confirm it, for every target (#1048)", async () => {
    const { TIMELINE_TARGETS } = await import("../../../src/services/timeline/registry.js");
    const { CAPABILITIES } = await import("../../../src/services/authz/capabilities.js");
    const { expandAlias } = await import("../../../src/services/authz/legacy-aliases.js");

    const dead: string[] = [];
    for (const [target, def] of Object.entries(TIMELINE_TARGETS)) {
      // A reader holds ONE of the declared read capabilities. Capability sets
      // only ever add grants, so a reader that cannot confirm is enough — no
      // combination can take `process` back off.
      const readsWithoutConfirming = def.readCapabilities.some(
        (capability) => !expandAlias(capability).includes(def.confirmPermission),
      );
      // And the confirm permission must still be reachable by SOMEBODY, or the
      // gate is dead in the other direction, which is #1047.
      const someoneCanConfirm = CAPABILITIES.some((capability) =>
        expandAlias(capability).includes(def.confirmPermission),
      );
      if (!readsWithoutConfirming || !someoneCanConfirm) {
        dead.push(
          `${target}: reads ${def.readCapabilities.join(" | ")} → confirms ${def.confirmPermission}`,
        );
      }
    }

    expect(
      dead,
      "every capability that may READ this target's timeline also grants its confirm " +
        "permission, so the confirm gate refuses nobody it has not already refused. Name a " +
        "narrower reader in `readCapabilities` — the `orders:author` shape, `MANAGE_NOT_PROCESS` " +
        "— or drop the separation from the registry's doc-comment.",
    ).toEqual([]);
  });
});
