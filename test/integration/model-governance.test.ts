import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../src/app.js";
import { FIRST_PARTY_MODELS } from "../helpers/first-party-models.js";
import { currentComposition } from "../../src/modules/composed.js";
import { buildExportBundle } from "../../src/services/privacy/export-bundle.js";
import { runAllPurgeJobs } from "../../src/services/retention/registry.js";
import { asAdmin } from "../helpers/actors.js";
import { prisma, resetDatabase } from "../helpers/db.js";

/**
 * A module that is off is still governed (M72 T72.7 AC2, AC5, AC6).
 *
 * The app below composes content and engagement and leaves commerce out, so
 * nothing of the shop is served. Its tables are still there and still hold
 * what they held: a person's orders are still theirs to be given a copy of,
 * and an expired webhook receipt is still expired. Disabled means "not
 * serving", never "not governed".
 *
 * The webhook receipts are the payments module's since M81 T81.8 (they were
 * commerce's), and payments are off here too: commerce brings them, and
 * nothing composed below depends on either.
 */

const DAY = 86_400_000;
let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({ modules: ["content", "engagement"] });
  await app.ready();
});
afterAll(async () => app?.close());
beforeEach(async () => resetDatabase());

describe("with commerce off", () => {
  // Not vacuous: commerce is really off in this app, so what follows is not
  // passing because the module happened to be composed.
  it("serves nothing of commerce and composes none of its models", () => {
    expect(app.hasRoute({ method: "GET", url: "/cart" })).toBe(false);
    const owners = currentComposition()!
      .slot("models")
      .owned.map((entry) => entry.owner);
    expect(owners).not.toContain("commerce");
    expect(owners).not.toContain("payments");
    expect(owners).toContain("content");
  });

  it("still gives a person their orders in their export (AC5)", async () => {
    const user = await prisma.user.create({ data: { email: `buyer-${Date.now()}@x.test` } });
    const order = await prisma.order.create({
      data: {
        orderNumber: `GOV-${Date.now()}`,
        userId: user.id,
        email: user.email!,
        currency: "EUR",
        subtotalCents: 1200,
        totalCents: 1200,
        netCents: 1000,
        vatCents: 200,
      },
    });
    const bundle = await buildExportBundle(user.id);
    const orders = bundle.sections.orders as { orderNumber: string }[];
    expect(orders.map((row) => row.orderNumber)).toEqual([order.orderNumber]);
  });

  it("still sweeps a table of a module that is off, on its own clock (AC6)", async () => {
    const expired = await prisma.webhookEvent.create({
      data: { id: `evt_old_${Date.now()}`, type: "payment_intent.succeeded" },
    });
    await prisma.webhookEvent.update({
      where: { id: expired.id },
      data: { createdAt: new Date(Date.now() - 200 * DAY) },
    });
    const fresh = await prisma.webhookEvent.create({
      data: { id: `evt_new_${Date.now()}`, type: "payment_intent.succeeded" },
    });

    const results = await runAllPurgeJobs();
    expect(results.find((result) => result.key === "webhook_events")).toMatchObject({
      model: "WebhookEvent",
      deleted: 1,
    });
    const left = await prisma.webhookEvent.findMany({ select: { id: true } });
    expect(left.map((row) => row.id)).toEqual([fresh.id]);
  });

  it("reports a module's table under its owner in the dry-run and the report (AC6)", async () => {
    const expired = await prisma.webhookEvent.create({
      data: { id: `evt_dry_${Date.now()}`, type: "charge.refunded" },
    });
    await prisma.webhookEvent.update({
      where: { id: expired.id },
      data: { createdAt: new Date(Date.now() - 200 * DAY) },
    });
    const admin = await asAdmin(app, ["settings:manage"]);

    const dryRun = await app.inject({
      method: "GET",
      url: "/admin/retention/dry-run",
      headers: { cookie: admin.cookie },
    });
    expect(dryRun.statusCode).toBe(200);
    const rows = dryRun.json().rows as { model: string; owner: string; job: string | null }[];
    expect(rows.find((row) => row.model === "WebhookEvent")).toMatchObject({
      owner: "payments",
      job: "webhook_events",
      count: 1,
      sample: [expired.id],
    });
    // Every row names its owner, and the owner is the one the registries record.
    const ownerOf = new Map(
      FIRST_PARTY_MODELS.map(({ owner, declaration }) => [declaration.model, owner]),
    );
    for (const row of rows) expect(row.owner, row.model).toBe(ownerOf.get(row.model) ?? "kernel");
    expect(new Set(rows.map((row) => row.owner))).toEqual(
      // M81 T81.16: the opt-in chat_bots module's inbox of updates is in the
      // registry the dry-run reads, as commerce's tables are with commerce off.
      new Set(["kernel", "content", "commerce", "payments", "engagement", "chat_bots", "helpdesk"]),
    );

    const report = await app.inject({
      method: "GET",
      url: "/admin/retention",
      headers: { cookie: admin.cookie },
    });
    expect(report.statusCode).toBe(200);
    expect(
      (report.json().rows as { model: string; owner: string }[]).find(
        (row) => row.model === "WebhookEvent",
      ),
    ).toMatchObject({ owner: "payments", job: "webhook_events" });
  });
});
