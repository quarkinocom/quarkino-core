import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const busts = vi.hoisted(() => ({
  locale: vi.fn(async () => {}),
  saleRules: vi.fn(async () => {}),
  input: vi.fn(async () => {}),
}));
vi.mock("../../src/lib/cache/locale-cache.js", async (original) => ({
  ...(await original<typeof import("../../src/lib/cache/locale-cache.js")>()),
  bustLocaleConfigCache: busts.locale,
}));
vi.mock("../../src/lib/cache/sale-rules-cache.js", async (original) => ({
  ...(await original<typeof import("../../src/lib/cache/sale-rules-cache.js")>()),
  bustSaleRulesCache: busts.saleRules,
}));
vi.mock("../../src/lib/cache/content-page-cache.js", async (original) => ({
  ...(await original<typeof import("../../src/lib/cache/content-page-cache.js")>()),
  bustKernelInput: busts.input,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asDeveloper } = await import("../helpers/actors.js");
const { createSetting, updateSetting, findSetting } =
  await import("../../src/repositories/settings/setting.repository.js");

/**
 * The two writes to a setting that busted nothing (#1311): a delete dropped the
 * pages and not the caches of its group, and a restore from the history dropped
 * neither; and a create left the pages that had read the key's absence. Each
 * changes the value a reader resolves, and owes what an edit owes.
 */
describe("a setting's create, delete and restore drop what its edit drops", () => {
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

  const probe = (group: string) =>
    createSetting("m76_bust_probe", { group, label: "Probe", type: "TEXT", value: "original" });

  it.each([
    ["locales", busts.locale, busts.saleRules],
    ["commerce", busts.saleRules, busts.locale],
  ] as const)("DELETE of a %s row drops that group's cache", async (group, dropped, kept) => {
    const developer = await asDeveloper(app);
    await probe(group);

    const res = await app.inject({
      method: "DELETE",
      url: "/admin/settings/m76_bust_probe",
      headers: { cookie: developer.cookie },
    });

    expect(res.statusCode).toBeLessThan(300);
    expect(await findSetting("m76_bust_probe")).toBeNull();
    expect(dropped).toHaveBeenCalledTimes(1);
    expect(kept).not.toHaveBeenCalled();
    expect(busts.input).toHaveBeenCalledWith("setting", "m76_bust_probe");
  });

  it.each([
    ["locales", busts.locale],
    ["commerce", busts.saleRules],
  ] as const)(
    "a restore of a %s row drops the pages and that group's cache",
    async (group, dropped) => {
      const developer = await asDeveloper(app);
      await probe(group);
      await updateSetting("m76_bust_probe", { value: "changed" });
      const record = await prisma.changeRecord.findFirstOrThrow({
        where: { targetType: "setting", targetId: "m76_bust_probe", operation: "UPDATE" },
        orderBy: { occurredAt: "desc" },
      });
      vi.clearAllMocks();

      const res = await app.inject({
        method: "POST",
        url: "/admin/history/setting/m76_bust_probe/restore",
        headers: { cookie: developer.cookie },
        payload: { changeRecordId: record.id },
      });

      expect(res.statusCode).toBe(200);
      expect((await findSetting("m76_bust_probe"))?.value).toBe("original");
      expect(dropped).toHaveBeenCalledTimes(1);
      expect(busts.input).toHaveBeenCalledWith("setting", "m76_bust_probe");
    },
  );

  it("a create drops the pages filed under the key while it had no row", async () => {
    const developer = await asDeveloper(app);

    const res = await app.inject({
      method: "POST",
      url: "/admin/settings",
      headers: { cookie: developer.cookie },
      payload: {
        key: "m76_bust_probe",
        group: "general",
        label: "Probe",
        type: "TEXT",
        value: "x",
      },
    });

    expect(res.statusCode).toBe(201);
    expect(busts.input).toHaveBeenCalledWith("setting", "m76_bust_probe");
  });

  it("a restore that moves a row back to its group drops the group it left too", async () => {
    const developer = await asDeveloper(app);
    await probe("locales");
    await updateSetting("m76_bust_probe", { group: "commerce" });
    const record = await prisma.changeRecord.findFirstOrThrow({
      where: { targetType: "setting", targetId: "m76_bust_probe", operation: "UPDATE" },
      orderBy: { occurredAt: "desc" },
    });
    vi.clearAllMocks();

    const res = await app.inject({
      method: "POST",
      url: "/admin/history/setting/m76_bust_probe/restore",
      headers: { cookie: developer.cookie },
      payload: { changeRecordId: record.id },
    });

    expect(res.statusCode).toBe(200);
    expect((await findSetting("m76_bust_probe"))?.group).toBe("locales");
    expect(busts.locale).toHaveBeenCalledTimes(1);
    expect(busts.saleRules).toHaveBeenCalledTimes(1);
  });
});
