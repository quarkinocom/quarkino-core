import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { syncNotificationEvents } from "../../src/services/notifications/events/sync.js";
import { everyNotificationEvent } from "../../src/services/notifications/events/registry.js";
import { composeFirstParty } from "../helpers/composition.js";

// The notification events are the modules' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * T10.4 — the registry→DB sync. Proves idempotency, backfill of new
 * routing/template rows, audience-driven routing, and that an admin's edits
 * survive a re-sync.
 */
describe("syncNotificationEvents (M10 T10.4)", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  afterAll(async () => {
    await resetDatabase();
  });

  it("seeds an event, routing, and template row per definition", async () => {
    await syncNotificationEvents(prisma);

    const events = await prisma.notificationEvent.count();
    expect(events).toBe(everyNotificationEvent().length);

    // A user-audience event gets a USER route + template per kind it declares:
    // the email and the inbox on, the metered text off.
    const conf = await prisma.notificationEvent.findUnique({
      where: { key: "order.confirmation" },
      include: { channels: { orderBy: { channelKind: "asc" } }, templates: true },
    });
    expect(conf?.audienceUser).toBe(true);
    const routes = conf?.channels.map((c) => [c.channelKind, c.audience, c.position, c.isEnabled]);
    expect(routes).toEqual([
      ["email", "USER", 0, true],
      ["inbox", "USER", 0, true],
      ["sms", "USER", 0, false],
    ]);
    const email = conf?.templates.find((t) => t.channelKind === "email");
    expect(email).toMatchObject({ audience: "USER", isCustomized: false });
    expect(email?.subject).toContain("confirmed");
  });

  it("routes the lead notification to the ADMIN audience", async () => {
    await syncNotificationEvents(prisma);
    const lead = await prisma.notificationEventChannel.findFirst({
      where: { eventKey: "form.lead_notification", channelKind: "email" },
    });
    expect(lead?.audience).toBe("ADMIN");
  });

  it("is idempotent — a second run makes no duplicates", async () => {
    await syncNotificationEvents(prisma);
    await syncNotificationEvents(prisma);

    expect(await prisma.notificationEvent.count()).toBe(everyNotificationEvent().length);
    const routes = await prisma.notificationEventChannel.count();
    const templates = await prisma.notificationTemplate.count();
    // One route + one template per (event × audience × KIND) since M41 T41.1d —
    // an event that also reaches the inbox has two of each. Computed from the
    // registry rather than pinned: a literal here would have to be edited by
    // every milestone that adds an event, and would be wrong on a merged tree
    // where two lanes each added one.
    const expected = everyNotificationEvent().reduce(
      (total, def) =>
        total + def.channels.length * ((def.audience.user ? 1 : 0) + (def.audience.admin ? 1 : 0)),
      0,
    );
    expect(routes).toBe(expected);
    expect(templates).toBe(expected);
  });

  it("🔴 seeds a route the event declares off as off, as the install does, and keeps an operator's answer", async () => {
    await syncNotificationEvents(prisma);
    const declaredOff = everyNotificationEvent().filter(
      (def) => (def.routedOffByDefault ?? []).length > 0,
    );
    expect(declaredOff.length).toBeGreaterThan(0);
    for (const def of declaredOff) {
      for (const channelKind of def.channels) {
        const route = await prisma.notificationEventChannel.findFirstOrThrow({
          where: { eventKey: def.key, channelKind, audience: "USER", position: 0 },
        });
        expect(route.isEnabled, `${def.key} ${channelKind}`).toBe(
          !def.routedOffByDefault!.includes(channelKind),
        );
      }
    }

    // The operator switches one on; a re-sync does not switch it back off.
    await prisma.notificationEventChannel.updateMany({
      where: { eventKey: "order.shipped", channelKind: "sms", position: 0 },
      data: { isEnabled: true },
    });
    await syncNotificationEvents(prisma);
    const sms = await prisma.notificationEventChannel.findFirstOrThrow({
      where: { eventKey: "order.shipped", channelKind: "sms", position: 0 },
    });
    expect(sms.isEnabled).toBe(true);
  });

  it("preserves an admin's isEnabled toggle and customized template on re-sync", async () => {
    await syncNotificationEvents(prisma);

    // Admin disables an event and edits + marks its template customized.
    await prisma.notificationEvent.update({
      where: { key: "account.welcome" },
      data: { isEnabled: false },
    });
    // One row named by its kind and locale: an event with several channels has a
    // template for each, and the read back must be the row the edit wrote.
    const tpl = await prisma.notificationTemplate.findFirst({
      where: { eventKey: "account.welcome", channelKind: "email", audience: "USER", locale: "en" },
    });
    await prisma.notificationTemplate.update({
      where: { id: tpl!.id },
      data: { subject: "Bespoke welcome", body: "<p>custom</p>", isCustomized: true },
    });

    await syncNotificationEvents(prisma);

    const event = await prisma.notificationEvent.findUnique({ where: { key: "account.welcome" } });
    expect(event?.isEnabled).toBe(false); // toggle survived
    const after = await prisma.notificationTemplate.findFirst({
      where: { eventKey: "account.welcome", channelKind: "email", audience: "USER", locale: "en" },
    });
    expect(after?.subject).toBe("Bespoke welcome"); // edit survived
    expect(after?.body).toBe("<p>custom</p>");
  });

  it("refreshes a NON-customized template to the current default on re-sync", async () => {
    await syncNotificationEvents(prisma);
    const tpl = await prisma.notificationTemplate.findFirst({
      where: { eventKey: "order.delivered", channelKind: "email", audience: "USER", locale: "en" },
    });
    // Simulate a stale default still marked non-customized.
    await prisma.notificationTemplate.update({
      where: { id: tpl!.id },
      data: { subject: "stale", body: "stale" },
    });

    await syncNotificationEvents(prisma);

    const after = await prisma.notificationTemplate.findFirst({
      where: { eventKey: "order.delivered", channelKind: "email", audience: "USER", locale: "en" },
    });
    expect(after?.subject).toContain("delivered"); // reset to the definition default
  });
});
