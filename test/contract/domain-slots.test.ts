import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "bullmq";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../src/app.js";
import { syncReferenceData } from "../../src/data/reference/sync.js";
import { notificationDeliveryQueue } from "../../src/lib/queue/queues.js";
import { processNotificationDelivery } from "../../src/lib/queue/workers/notification-delivery.worker.js";
import { runInComposition } from "../../src/modules/composed.js";
import { composeUnits } from "../../src/modules/composition.js";
import { composeSelection } from "../../src/modules/locales-unit.js";
import type { SlotName } from "../../src/modules/contributions.js";
import { defineModule } from "../../src/modules/define.js";
import { MODULES } from "../../src/modules/index.js";
import { selectModules } from "../../src/modules/selection.js";
import { definePreference } from "../../src/services/account/preferences/define.js";
import { silencingPreference } from "../../src/services/account/preferences/registry.js";
import { defineSalePanel } from "../../src/services/commerce/sale-rules/define.js";
import { ALL_SALE_PANELS } from "../../src/services/commerce/sale-rules/panels.js";
import { ALL_FILTERS } from "../../src/services/content/filters/registry.js";
import { defineFieldType } from "../../src/services/fields/define.js";
import { getFieldType } from "../../src/services/fields/registry.js";
import { ALL_FIELD_TYPES } from "../../src/services/fields/types/index.js";
import { defineNotificationEvent } from "../../src/services/notifications/events/define.js";
import { getEventDefinition } from "../../src/services/notifications/events/registry.js";
import {
  notify,
  type NotificationDeliveryJobData,
} from "../../src/services/notifications/notify.js";
import { reminderScanners } from "../../src/services/notifications/reminders/scanners.js";
import { claimEffects } from "../../src/services/order/claim/effects.js";
import { orderEffects } from "../../src/services/order/workflow/effects.js";
import { storedKeyProblems } from "../../src/services/order/workflow/stored-keys.js";
import { ALL_CONTRIBUTORS } from "../../src/services/seo/sitemap/registry.js";
import { asDeveloper, asUser } from "../helpers/actors.js";
import { prisma, resetDatabase, seedOrderWorkflowForTest } from "../helpers/db.js";
import { syncReference } from "../helpers/reference.js";
import { reminders } from "../../src/services/notifications/reminders/reference-data.js";
import {
  fireReminder,
  scanDueReminders,
} from "../../src/services/notifications/reminders/scheduler.js";
import { logger } from "../../src/lib/logger.js";

/**
 * The domain registries, opened (M72 T72.3): notification events, field
 * types, content filters, sale panels, reminder scanners, sitemap
 * contributors, and the order and claim effects. These are the ones stored
 * data names by key, so each has the rule beside it: a key stored for a
 * disabled module is kept, never deleted, and a read that meets it degrades
 * instead of failing.
 */

// The registries that still keep a list of every entry the core has. The
// notification events keep none (M76 D76.4): the manifests are the only list.
const SLOTS: readonly [SlotName, readonly unknown[]][] = [
  ["fieldTypes", ALL_FIELD_TYPES],
  ["contentFilters", ALL_FILTERS],
  ["salePanels", ALL_SALE_PANELS],
  ["reminderScanners", reminderScanners],
  ["sitemap", ALL_CONTRIBUTORS],
  ["orderEffects", orderEffects],
  ["claimEffects", claimEffects],
];

const keysContributedBy = (id: string, slot: SlotName) =>
  (
    (MODULES.units.find((unit) => unit.id === id)?.contributes[slot] ?? []) as readonly {
      key: string;
    }[]
  ).map((entry) => entry.key);

// --- A module from outside the core: an event, a switch for it, a field type.

const PROBE_EVENT = "probe.pinged";
const probeEvent = defineNotificationEvent({
  key: PROBE_EVENT,
  transactional: true,
  label: "Probe pinged",
  description: "A module outside the core notifying a person.",
  audience: { user: true },
  group: "community",
  channels: ["INBOX"],
  variables: ["what"],
  defaults: { subject: "Pinged about {{what}}", body: "<p>Pinged about {{what}}.</p>" },
});
const probePreference = definePreference({
  key: "notifications.probe_pings",
  type: "boolean",
  default: true,
  labelKey: "test.probe_pings",
  silences: [PROBE_EVENT],
});
const probeRating = defineFieldType({
  ...getFieldType("number")!,
  key: "probe_rating",
  label: "Rating",
  surfaces: ["profile"],
});
const probe = defineModule({
  id: "probe_domain",
  label: "Probe",
  description: "Contributes an event, a preference silencing it, and a profile field type.",
  contributes: {
    notificationEvents: [probeEvent],
    preferences: [probePreference],
    fieldTypes: [probeRating],
  },
});

describe("every module enabled (AC1)", () => {
  const all = composeUnits(MODULES.units);

  it.each(SLOTS)(
    "%s: the manifests contribute exactly the entries the core has, each once",
    (slot, every) => {
      const composed = all.slot(slot).entries;
      expect(new Set(composed)).toEqual(new Set(every));
      expect(composed).toHaveLength(every.length);
    },
  );

  it("mirrors the same event catalogue into the database, whichever modules are synced", async () => {
    await resetDatabase();
    await syncReferenceData(prisma, { modules: "all", only: ["notifications.events"] });
    const keys = async () =>
      (await prisma.notificationEvent.findMany({ select: { key: true } })).map((row) => row.key);
    const everything = await keys();
    const defined = composeUnits(MODULES.units).slot<{ key: string }>("notificationEvents").entries;
    expect(new Set(everything)).toEqual(new Set(defined.map((event) => event.key)));
    // With content alone, the kernel still keeps every event's row: a disabled
    // module's rows are kept, and synced, never deleted.
    await syncReferenceData(prisma, { modules: ["content"], only: ["notifications.events"] });
    expect(new Set(await keys())).toEqual(new Set(everything));
  });
});

describe("the composition refuses what a registry cannot hold", () => {
  it("a preference silencing an event no unit composed here sends", () => {
    const orphan = defineModule({
      id: "orphan_switch",
      label: "Orphan switch",
      description: "A preference without its event.",
      contributes: { preferences: [probePreference] },
    });
    expect(() => composeUnits(selectModules(["content", orphan]).units)).toThrow(
      /"orphan_switch" contributes "notifications\.probe_pings" to preferences, which its registry refuses: it silences "probe\.pinged", which no unit composed here sends/,
    );
  });

  it("a field type offered on a surface that stores an enum", () => {
    expect(() =>
      defineFieldType({ ...getFieldType("number")!, key: "probe_score", surfaces: ["content"] }),
    ).toThrow(/is offered on "content", which stores its field's type as an enum/);
  });
});

describe("commerce disabled: its stored keys are kept, and not shown (AC2)", () => {
  let app: FastifyInstance;
  const commerceEvents = keysContributedBy("commerce", "notificationEvents");

  beforeAll(async () => {
    app = await buildApp({ modules: ["content", "engagement"] });
    await app.ready();
  });
  afterAll(async () => app?.close());
  beforeEach(async () => {
    await resetDatabase();
    // What an install with every module left behind: the whole catalogue, the
    // commerce workflow and its reminders.
    await syncReferenceData(prisma, {
      modules: "all",
      only: ["notifications.events", "notifications.routes"],
    });
    await seedOrderWorkflowForTest();
    await syncReference(reminders);
  });

  it("lists no commerce event to operators, and answers one by key as unknown", async () => {
    const dev = await asDeveloper(app);
    const res = await app.inject({
      method: "GET",
      url: "/admin/notifications/events?pageSize=100",
      headers: { cookie: dev.cookie },
    });
    expect(res.statusCode).toBe(200);
    const listed = (res.json().groups as { events: { key: string }[] }[]).flatMap((group) =>
      group.events.map((event) => event.key),
    );
    expect(listed.filter((key) => commerceEvents.includes(key))).toEqual([]);
    expect(listed).toContain("case.submitted");

    const one = (key: string) =>
      app.inject({
        method: "GET",
        url: `/admin/notifications/events/${key}`,
        headers: { cookie: dev.cookie },
      });
    expect((await one("order.shipped")).statusCode).toBe(404);
    expect((await one("case.submitted")).statusCode).toBe(200);
    // The rows are all still there.
    expect(await prisma.notificationEvent.count({ where: { key: { in: commerceEvents } } })).toBe(
      commerceEvents.length,
    );
  });

  it("keeps a person's answer to a commerce preference through an unrelated edit", async () => {
    const user = await asUser(app);
    await prisma.user.update({
      where: { id: user.id },
      data: {
        preferences: {
          "notifications.order_updates": false,
          "notifications.community_replies": true,
        },
      },
    });
    const res = await app.inject({
      method: "PATCH",
      url: "/me/preferences",
      headers: { cookie: user.cookie },
      payload: { "notifications.community_replies": false },
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.stringify(res.json())).not.toContain("notifications.order_updates");
    const stored = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(stored.preferences).toEqual({
      "notifications.order_updates": false,
      "notifications.community_replies": false,
    });
  });

  it("skips a stored commerce reminder quietly, and says its module is off", async () => {
    // As a worker without commerce composes it: knowing commerce's scanners.
    const withoutCommerce = composeSelection(selectModules(["content", "engagement"]), undefined);
    await prisma.notificationReminder.update({
      where: { key: "order.unpaid" },
      data: { isEnabled: true },
    });
    // Beside it, a trigger no unit defines at all: still a mistake, still said.
    await prisma.notificationReminder.update({
      where: { key: "cart.abandoned" },
      data: { isEnabled: true, trigger: "no_such_scanner" },
    });
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => logger);
    try {
      await runInComposition(withoutCommerce, () => scanDueReminders());
      const warned = warn.mock.calls.map(([fields]) => (fields as { trigger?: string }).trigger);
      expect(warned).toEqual(["no_such_scanner"]);
    } finally {
      warn.mockRestore();
    }

    const occurrence = await prisma.notificationReminderOccurrence.create({
      data: {
        reminderKey: "order.unpaid",
        subjectType: "order",
        subjectId: "order-1",
        offsetMinutes: 60,
        dueAt: new Date(Date.now() - 60_000),
      },
    });
    await runInComposition(withoutCommerce, () => fireReminder(occurrence.id));
    expect(
      await prisma.notificationReminderOccurrence.findUniqueOrThrow({
        where: { id: occurrence.id },
      }),
    ).toMatchObject({ status: "SKIPPED", reason: "its module is not enabled on this instance" });
    // The reminder itself is left as the operator set it, for when commerce is back.
    expect(
      (await prisma.notificationReminder.findUniqueOrThrow({ where: { key: "order.unpaid" } }))
        .isEnabled,
    ).toBe(true);
  });

  it("says, on every sync, what it keeps for the module that is off", async () => {
    const report = await syncReferenceData(prisma, {
      modules: ["content", "engagement"],
      only: ["notifications.events"],
    });
    const commerce = report.kept?.find((entry) => entry.module === "commerce");
    expect(commerce?.kept).toEqual(
      expect.arrayContaining([
        {
          what: "notification events, with their routes and templates",
          count: commerceEvents.length,
        },
        { what: "reminders", count: 5 },
      ]),
    );
    expect(commerce?.kept.some((entry) => entry.what.startsWith("order transitions"))).toBe(true);
  });
});

describe("a module's field type, with the module off (AC3)", () => {
  let withProbe: FastifyInstance;
  let without: FastifyInstance;

  beforeAll(async () => {
    withProbe = await buildApp({ modules: ["content", probe] });
    without = await buildApp({ modules: ["content"] });
    await Promise.all([withProbe.ready(), without.ready()]);
  });
  afterAll(async () => {
    await withProbe?.close();
    await without?.close();
  });
  beforeEach(async () => {
    await resetDatabase();
    await prisma.profileFieldDefinition.create({
      data: { key: "rating", label: "Rating", type: "probe_rating" },
    });
  });

  const patch = (app: FastifyInstance, cookie: string, payload: object) =>
    app.inject({ method: "PATCH", url: "/me/profile", headers: { cookie }, payload });

  it("keeps the stored value, marks the field, and refuses only a write to it", async () => {
    const user = await asUser(withProbe);
    expect((await patch(withProbe, user.cookie, { metadata: { rating: 4 } })).statusCode).toBe(200);

    const fields = await without.inject({
      method: "GET",
      url: "/me/profile-fields",
      headers: { cookie: user.cookie },
    });
    expect(fields.statusCode).toBe(200);
    const rating = (fields.json().fields as { key: string }[]).find((f) => f.key === "rating");
    expect(rating).toMatchObject({ key: "rating", unavailable: true, readOnly: true });

    const refused = await patch(without, user.cookie, { metadata: { rating: 5 } });
    expect(refused.statusCode).toBe(422);
    expect(JSON.stringify(refused.json())).toContain("does not have installed");

    const other = await patch(without, user.cookie, { firstName: "Ada" });
    expect(other.statusCode).toBe(200);
    const stored = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(stored.metadata).toMatchObject({ rating: 4 });
    expect(stored.firstName).toBe("Ada");

    // Back with its module, the field is an ordinary one again.
    const back = await withProbe.inject({
      method: "GET",
      url: "/me/profile-fields",
      headers: { cookie: user.cookie },
    });
    const again = (back.json().fields as { key: string }[]).find((f) => f.key === "rating");
    expect(again).toMatchObject({ unavailable: false, readOnly: false });
  });
});

describe("the stored workflow is held to the composition (AC4)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
  });
  afterAll(async () => {
    await resetDatabase();
  });

  // The two cases that call this build and boot two whole apps each: about 3 s
  // here, and 12.2 s and over 15 s on the runner with nothing else on it
  // (7787), past the 15 s default. They get 60 s.
  const ready = async (options: Parameters<typeof buildApp>[0]) => {
    const app = await buildApp({ ...options, verifyStoredData: true });
    try {
      await app.ready();
    } finally {
      await app.close();
    }
  };

  it("refuses to serve when a stored transition names an effect nobody registered", async () => {
    await prisma.orderTransition.update({
      where: { key: "hand_to_courier" },
      data: { effectKeys: { push: "effect.probe_missing" } },
    });
    await expect(ready({})).rejects.toThrow(
      /order hand_to_courier: effect\.probe_missing \(no effect "effect\.probe_missing" is registered here\)/,
    );
    // Commerce is not running, so its workflow is not this instance's to check.
    await expect(ready({ modules: ["content"] })).resolves.toBeUndefined();
  }, 60_000);

  it("refuses a notified event this instance does not send, and serves once it does", async () => {
    await prisma.orderTransition.update({
      where: { key: "hand_to_courier" },
      data: { postEffectKeys: { push: `post.notify:${PROBE_EVENT}` } },
    });
    await expect(ready({})).rejects.toThrow(/no event "probe\.pinged" is sent here/);
    await expect(ready({ modules: ["content", "commerce", probe] })).resolves.toBeUndefined();
  }, 60_000);

  it("names an effect listed under the wrong kind", () => {
    const composition = composeUnits(MODULES.units);
    const problems = storedKeyProblems(
      [
        {
          key: "t",
          guardKeys: ["effect.mark_paid"],
          preEffectKeys: [],
          effectKeys: [],
          postEffectKeys: [],
        },
      ],
      composition,
      "orderEffects",
    );
    expect(problems).toEqual(["t: effect.mark_paid (a effect, listed as a guard)"]);
  });
});

describe("a module's notification event is an event like any other (AC5)", () => {
  const composition = composeUnits(selectModules(["content", probe]).units);
  const inProbe = <T>(fn: () => T) => runInComposition(composition, fn);

  async function drain(): Promise<void> {
    const jobs = await notificationDeliveryQueue.getJobs(["waiting", "delayed", "prioritized"]);
    for (const job of jobs) {
      await inProbe(() => processNotificationDelivery(job as Job<NotificationDeliveryJobData>));
    }
  }

  beforeEach(async () => {
    await resetDatabase();
    await notificationDeliveryQueue.obliterate({ force: true });
    await syncReferenceData(prisma, {
      modules: ["content", probe],
      only: ["notifications.events", "notifications.routes", "notifications.templates"],
    });
    await prisma.notificationChannel.create({
      data: { name: "In-app inbox", type: "INBOX", isDefault: true, isActive: true, config: {} },
    });
  });
  afterAll(async () => {
    await notificationDeliveryQueue.obliterate({ force: true });
    await resetDatabase();
  });

  it("is a key notify() accepts only where its module runs", () => {
    expect(inProbe(() => getEventDefinition(PROBE_EVENT))?.key).toBe(PROBE_EVENT);
    const contentOnly = composeUnits(selectModules(["content"]).units);
    expect(runInComposition(contentOnly, () => getEventDefinition(PROBE_EVENT))).toBeUndefined();
  });

  it("is sent with the template the sync seeded, and silenced by its own preference", async () => {
    const user = await prisma.user.create({ data: { email: "pinged@example.test", locale: "en" } });
    await inProbe(() =>
      notify(PROBE_EVENT, { what: "the release" }, { user: user.email!, dedupeKey: "probe-1" }),
    );
    await drain();
    const [row] = await prisma.userNotification.findMany({ where: { userId: user.id } });
    expect(row).toMatchObject({ kind: PROBE_EVENT, title: "Pinged about the release" });

    expect(inProbe(() => silencingPreference(PROBE_EVENT))).toBe("notifications.probe_pings");
    await prisma.user.update({
      where: { id: user.id },
      data: { preferences: { "notifications.probe_pings": false } },
    });
    await inProbe(() =>
      notify(PROBE_EVENT, { what: "the next one" }, { user: user.email!, dedupeKey: "probe-2" }),
    );
    await drain();
    expect(await prisma.userNotification.count({ where: { userId: user.id } })).toBe(1);
  });
});

/**
 * A sale panel's feature is checked where the panel is composed, against the
 * features of the units composed with it (M76 D76.4): the sale-rule registry
 * no longer reads a list of every feature at module load, so this is the one
 * place the check runs.
 */
describe("a sale panel names a feature the units composed with it declare", () => {
  const withPanel = (dependsOn: string[], featureKey: string) =>
    defineModule({
      id: "probe_panel",
      label: "Probe panel",
      description: "Contributes one sale panel gated on a feature.",
      dependsOn,
      contributes: {
        salePanels: [
          defineSalePanel({
            key: "probe_rules",
            titleKey: "test.probe_rules",
            group: "money",
            featureKey,
            fields: [],
            defaults: {},
          }),
        ],
      },
    });

  it("refuses one naming a feature no unit declares, at composition", () => {
    const probe = withPanel(["commerce"], "nope");
    const selection = selectModules(["content", "commerce", probe]);
    expect(() => composeUnits(selection.units, selection.known)).toThrow(
      'salePanels, as composed, is refused: Sale panel "probe_rules" depends on an unknown feature: "nope"',
    );
  });

  it("refuses one naming the feature of a module that is not composed with it", () => {
    // Engagement's feature, with engagement known and off: the panel is
    // composed with commerce, and nothing composed with it declares the feature.
    const probe = withPanel(["commerce"], "newsletter");
    const selection = selectModules(["content", "commerce", probe]);
    expect(() => composeUnits(selection.units, selection.known)).toThrow(
      /depends on an unknown feature: "newsletter"/,
    );
  });

  it("leaves a panel out where commerce, which declares the slot, is off (M76 D76.8)", () => {
    // Sale panels are commerce's extension point. A unit that fills it where
    // commerce is known and not composed contributes nothing, as a disabled
    // module's entries are left out; where commerce is not known at all, the
    // slot is nobody's and the contribution is refused.
    const probe = withPanel(["content"], "coupons");
    const selection = selectModules(["content", probe]);
    expect(composeUnits(selection.units, selection.known).slot("salePanels").entries).toEqual([]);
    expect(() => composeUnits(selection.units)).toThrow(
      /"probe_panel" contributes to "salePanels", which no unit known here declares/,
    );
  });

  it("composes one naming a feature its units declare", () => {
    const probe = withPanel(["commerce"], "coupons");
    // With the units it knows beside it, as an entry point composes (M76 D76.4).
    const selection = selectModules(["content", "commerce", probe]);
    expect(() => composeUnits(selection.units, selection.known)).not.toThrow();
  });
});
