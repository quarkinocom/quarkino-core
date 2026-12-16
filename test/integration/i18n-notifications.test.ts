import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

/**
 * M28 T28.11 — the notifications sweep. The opt-in ops event
 * content.published.missing_default_locale fires (once per group) only when the
 * guard setting is ON and a routable entry is published in a non-default
 * language without its default-locale sister; a translation write stays
 * audit-only (no notification).
 */

const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { rootAccess } = await import("../helpers/access.js");
const { publishEntryForAdmin } = await import("../../src/services/content/entry-admin.service.js");
const { syncNotificationEvents } = await import("../../src/services/notifications/events/sync.js");
const { notificationTranslations } =
  await import("../../src/services/notifications/reference-data.js");
const { syncReference } = await import("../helpers/reference.js");
const { getEventDefinition } = await import("../../src/services/notifications/events/registry.js");

const EVENT = "content.published.missing_default_locale";

describe("i18n notifications sweep (M28 T28.11)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    fakeRedis.store.clear();
  });

  async function enableGuard(): Promise<void> {
    await prisma.setting.create({
      data: {
        key: "i18n_missing_default_locale_alert",
        group: "notifications",
        label: "Alert",
        type: "BOOLEAN",
        value: true,
      },
    });
  }

  async function makeType() {
    return prisma.contentType.create({
      data: { key: "page", name: "Page", kind: "COLLECTION", isRoutable: true },
    });
  }

  async function makeEntry(
    typeId: string,
    opts: { locale: string; status: "DRAFT" | "PUBLISHED"; group: string; slug: string },
  ) {
    return prisma.entry.create({
      data: {
        contentTypeId: typeId,
        translationGroupId: opts.group,
        slug: opts.slug,
        urlEncode: opts.slug,
        title: opts.slug,
        locale: opts.locale,
        status: opts.status,
        data: {},
        ...(opts.status === "PUBLISHED" ? { publishedAt: new Date() } : {}),
      },
    });
  }

  const eventCalls = () => notifyMock.notify.mock.calls.filter((c) => c[0] === EVENT);

  it("never fires when the guard setting is OFF (default) (AC2)", async () => {
    const type = await makeType();
    const fa = await makeEntry(type.id, { locale: "fa", status: "DRAFT", group: "g1", slug: "a" });
    await publishEntryForAdmin(fa.id, rootAccess());
    expect(eventCalls()).toHaveLength(0);
  });

  it("fires one ops alert when ON and the default-locale sister is absent (AC1)", async () => {
    await enableGuard();
    const type = await makeType();
    const fa = await makeEntry(type.id, { locale: "fa", status: "DRAFT", group: "g2", slug: "b" });
    await publishEntryForAdmin(fa.id, rootAccess());

    const calls = eventCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]![1]).toMatchObject({ locale: "fa", defaultLocale: "en", entryType: "page" });
    expect(calls[0]![2]).toMatchObject({ dedupeKey: "missing-default-locale:g2" });
  });

  it("does NOT fire when a published default-locale (en) sister exists (AC1)", async () => {
    await enableGuard();
    const type = await makeType();
    await makeEntry(type.id, { locale: "en", status: "PUBLISHED", group: "g3", slug: "c" });
    const fa = await makeEntry(type.id, { locale: "fa", status: "DRAFT", group: "g3", slug: "c" });
    await publishEntryForAdmin(fa.id, rootAccess());
    expect(eventCalls()).toHaveLength(0);
  });

  it("uses one dedupe key per group across two publishes in the same group", async () => {
    await enableGuard();
    const type = await makeType();
    const fa = await makeEntry(type.id, { locale: "fa", status: "DRAFT", group: "g4", slug: "d" });
    const de = await makeEntry(type.id, { locale: "de", status: "DRAFT", group: "g4", slug: "d" });
    await publishEntryForAdmin(fa.id, rootAccess());
    await publishEntryForAdmin(de.id, rootAccess());

    const keys = eventCalls().map((c) => (c[2] as { dedupeKey?: string }).dedupeKey);
    expect(keys).toEqual(["missing-default-locale:g4", "missing-default-locale:g4"]);
  });

  it("a translation write is audit-only — no notification, but an audit row (AC3)", async () => {
    const admin = await prisma.user.create({
      data: { email: "a@x.com", role: "ADMIN" },
    });
    await giveSystemRole(admin.id, "super_admin");
    const cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    const tax = await prisma.taxonomy.create({
      data: { key: "cat", name: "Cat", hierarchical: true, contentTypeKeys: [] },
    });
    const term = await prisma.term.create({
      data: { taxonomyId: tax.id, name: "Shoes", slug: "shoes", path: "/", depth: 0 },
    });

    const res = await app.inject({
      method: "PUT",
      url: `/admin/i18n/translatable/term/${term.id}`,
      headers: { cookie },
      payload: { locale: "fa", values: { name: "کفش" } },
    });
    expect(res.statusCode).toBe(200);

    expect(notifyMock.notify).not.toHaveBeenCalled();
    const audit = await prisma.auditLog.findFirst({ where: { action: "translation.write" } });
    expect(audit).toBeTruthy();
    expect(audit?.targetId).toBe(`term:${term.id}`);
  });

  it("registers the event with ops audience + en default; fa template seeds (AC4)", async () => {
    const def = getEventDefinition(EVENT);
    expect(def?.audience.admin).toBe(true);
    expect(def?.defaults.subject).toBeTruthy(); // en default template

    // The fa ADMIN template seeds off the synced en base.
    await syncNotificationEvents(prisma);
    await syncReference(notificationTranslations);
    const faTemplate = await prisma.notificationTemplate.findUnique({
      where: {
        eventKey_channelKind_audience_locale: {
          eventKey: EVENT,
          channelKind: "email",
          audience: "ADMIN",
          locale: "fa",
        },
      },
    });
    expect(faTemplate?.subject).toContain("زبان پیش‌فرض");
  });
});
