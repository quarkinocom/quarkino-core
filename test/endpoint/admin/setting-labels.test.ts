import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

/**
 * The settings in the reader's language (#20 D14, D-012 G; backlog 1474).
 *
 * A setting's label is a stored column the sync keeps at its spec's literal,
 * so the code's word is answered while the row still carries it. The
 * instance's own translation, and a label an operator rewrote, are theirs and
 * win. A panel that sends a label back in Persian does not write it.
 */

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");

let app: FastifyInstance;
let cookie: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  await resetDatabase();
  await app.close();
});
beforeEach(async () => {
  await resetDatabase();
  cookie = (await asAdmin(app, ["settings:manage"])).cookie;
});

const PERSIAN = /[\u0600-\u06FF]/;
const DIRECTION = {
  options: [
    { value: "ltr", label: "Left-to-right" },
    { value: "rtl", label: "Right-to-left" },
  ],
};

const seed = (key: string, over: Record<string, unknown> = {}) =>
  prisma.setting.create({
    data: { key, group: "general", label: key, type: "TEXT", value: "v", ...over } as never,
  });
const get = (url: string, locale: string) =>
  app.inject({ method: "GET", url, headers: { cookie, "accept-language": locale } });

interface Row {
  key: string;
  label: string;
  labelKey: string | null;
  config: { options?: { value: string; label: string }[] } | null;
}
const row = (body: { settings: Row[] }, key: string) => body.settings.find((s) => s.key === key)!;

describe("GET /admin/settings/ — the settings in the reader's language", () => {
  it("🔴 L1 — labels, options and group headings are Persian in fa and English in en, with their keys", async () => {
    await seed("site_title", { label: "Site title" });
    await seed("text_direction", {
      group: "branding",
      label: "Text direction",
      type: "SELECT",
      value: "ltr",
      config: DIRECTION,
    });

    const fa = (await get("/admin/settings/", "fa")).json();
    expect(row(fa, "site_title")).toMatchObject({
      label: "عنوان سایت",
      labelKey: "kernel_setting.site_title.label",
    });
    const direction = row(fa, "text_direction");
    expect(direction.label).toMatch(PERSIAN);
    expect(direction.config!.options).toEqual([
      { value: "ltr", label: "چپ‌به‌راست" },
      { value: "rtl", label: "راست‌به‌چپ" },
    ]);
    expect(fa.groups).toContainEqual({
      key: "general",
      label: "عمومی",
      labelKey: "kernel_setting.group.general",
    });
    expect(fa.groups).toContainEqual({
      key: "branding",
      label: "برند",
      labelKey: "kernel_setting.group.branding",
    });

    const en = (await get("/admin/settings/", "en")).json();
    expect(row(en, "site_title").label).toBe("Site title");
    expect(row(en, "text_direction").config!.options![1]!.label).toBe("Right-to-left");
    expect(en.groups).toContainEqual({
      key: "general",
      label: "General",
      labelKey: "kernel_setting.group.general",
    });
  });

  it("🔴 the instance's own translation and an operator's own label win over the code's word", async () => {
    await seed("site_title", { label: "Site title" });
    await seed("tagline", { label: "Our motto" });
    await seed("house_rule", { label: "House rule", group: "house" });
    await prisma.translation.create({
      data: {
        entityType: "setting",
        entityId: "site_title",
        field: "label",
        locale: "fa",
        value: "نام فروشگاه ما",
      },
    });

    const fa = (await get("/admin/settings/", "fa")).json();
    expect(row(fa, "site_title")).toMatchObject({ label: "نام فروشگاه ما", labelKey: null });
    expect(row(fa, "tagline"), "a label the operator rewrote").toMatchObject({
      label: "Our motto",
      labelKey: null,
    });
    expect(row(fa, "house_rule"), "a setting no spec declares").toMatchObject({
      label: "House rule",
      labelKey: null,
    });
    expect(fa.groups, "an operator's own group answers its key").toContainEqual({
      key: "house",
      label: "house",
      labelKey: null,
    });
  });
});

describe("GET /admin/settings/{key} and PATCH — one setting", () => {
  it("🔴 L1 — read in Persian, sent back whole, the stored label stays the literal", async () => {
    await seed("site_title", { label: "Site title", value: "Shop" });

    const fa = await get("/admin/settings/site_title", "fa");
    expect(fa.json().setting).toMatchObject({
      label: "عنوان سایت",
      labelKey: "kernel_setting.site_title.label",
    });

    const patched = await app.inject({
      method: "PATCH",
      url: "/admin/settings/site_title",
      headers: { cookie, "accept-language": "fa" },
      payload: { label: fa.json().setting.label, value: "Our shop" },
    });
    expect(patched.statusCode).toBe(200);
    const stored = await prisma.setting.findUniqueOrThrow({ where: { key: "site_title" } });
    expect(stored).toMatchObject({ label: "Site title", value: "Our shop" });
    expect((await get("/admin/settings/site_title", "en")).json().setting.label).toBe("Site title");
  });

  it("an operator's own new label is still written", async () => {
    await seed("site_title", { label: "Site title" });
    const patched = await app.inject({
      method: "PATCH",
      url: "/admin/settings/site_title",
      headers: { cookie },
      payload: { label: "Name of the shop" },
    });
    expect(patched.statusCode).toBe(200);
    const stored = await prisma.setting.findUniqueOrThrow({ where: { key: "site_title" } });
    expect(stored.label).toBe("Name of the shop");
  });
});
