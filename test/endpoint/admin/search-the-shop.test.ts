import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../../../src/app.js";
import { asAdmin, asAdminWithCapability } from "../../helpers/actors.js";
import { prisma, resetDatabase } from "../../helpers/db.js";

/**
 * `GET /admin/search/` and `GET /admin/navigation/`: the shop itself is found by
 * its words. A setting and a field of the site's own page, in either language,
 * with what people call them; and each menu item carries what to find it by.
 *
 *   W1. 🔴 a setting by its name in either language, a synonym or its key, with
 *       the address that opens it.
 *   W2. 🔴 a name and never a value; nothing for whoever may not list settings,
 *       and nothing of a group closed to them.
 *   W3. 🔴 a field of a page the shop has one of, by its label and an inner one's.
 *   W4. a menu item's keywords.
 */

interface Hit {
  id: string;
  title: string;
  subtitle: string;
  adminPath: string;
}

describe("GET /admin/search/ — the shop by its words", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
  });

  const read = async (cookie: string, url: string, locale = "fa") => {
    const res = await app.inject({
      method: "GET",
      url,
      headers: { cookie, "accept-language": locale },
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    return res;
  };
  const hits = async (cookie: string, q: string, provider: string, locale = "fa") => {
    const res = await read(cookie, `/admin/search/?q=${encodeURIComponent(q)}`, locale);
    const group = res
      .json()
      .groups.find((each: { provider: string }) => each.provider === provider);
    return (group?.hits ?? []) as Hit[];
  };

  const putSetting = (key: string, group: string, label: string, value = "x") =>
    prisma.setting.upsert({
      where: { key },
      update: { group, label, value },
      create: { key, group, label, type: "TEXT", value },
    });

  it("🔴 W1 finds a setting by either language, by what people call it, and by its key", async () => {
    const { cookie } = await asAdmin(app);
    await putSetting("logo", "branding", "Logo");
    for (const q of ["لوگو", "logo", "آرم", "نشان"]) {
      expect((await hits(cookie, q, "settings"))[0], q).toMatchObject({
        id: "logo",
        title: "لوگو",
        adminPath: "/system/settings?group=branding&setting=logo",
      });
    }
    expect((await hits(cookie, "لوگو", "settings", "en"))[0]!.title).toBe("Logo");
  });

  it("🔒 W2 names a setting and never its value, only to whoever may list it", async () => {
    await putSetting("shop_note", "general", "Zebra note", "the-hidden-value");
    await putSetting("zebra_install", "instance", "Zebra install", "x");

    const reader = await asAdminWithCapability(app, ["settings:manage"]);
    const res = await read(reader.cookie, "/admin/search/?q=zebra", "en");
    expect(res.body).toContain("Zebra note");
    expect(res.body).not.toContain("the-hidden-value");
    expect(res.body, "a group its screen would not list").not.toContain("Zebra install");
    expect(await hits(reader.cookie, "the-hidden-value", "settings")).toEqual([]);

    const other = await asAdminWithCapability(app, ["media:manage"]);
    expect((await read(other.cookie, "/admin/search/?q=zebra", "en")).body).not.toContain("Zebra");
  });

  it("🔴 W3 finds a field of the shop's own page, by its label and by one inside it", async () => {
    const { cookie } = await asAdmin(app);
    const type = await prisma.contentType.create({
      data: {
        key: "shop-facts",
        name: "Shop facts",
        kind: "SINGLETON",
        fields: {
          create: [
            {
              field: {
                create: {
                  key: "opening_hours",
                  label: "ساعت کاری",
                  type: "GROUP",
                  config: { subFields: [{ key: "friday", label: "جمعه", type: "TEXT" }] },
                },
              },
            },
          ],
        },
      },
    });
    expect(await hits(cookie, "ساعت کاری", "site_fields"), "nobody made the page yet").toEqual([]);

    const entry = await prisma.entry.create({
      data: { contentTypeId: type.id, title: "Facts", slug: "facts", locale: "en", data: {} },
    });
    const found = {
      id: `${entry.id}:opening_hours`,
      title: "ساعت کاری",
      subtitle: "Shop facts",
      adminPath: `/content/entries/${entry.id}?field=opening_hours`,
    };
    for (const q of ["ساعت کاری", "ساعت", "جمعه"]) {
      expect((await hits(cookie, q, "site_fields"))[0], q).toMatchObject(found);
    }
    await prisma.entry.update({ where: { id: entry.id }, data: { deletedAt: new Date() } });
    expect(await hits(cookie, "ساعت کاری", "site_fields"), "a trashed page").toEqual([]);
  });

  it("W4 gives each menu item its other name and what people call it", async () => {
    const { cookie } = await asAdmin(app);
    const items = async (locale: string) =>
      new Map<string, { label: string; keywords: string[] }>(
        (await read(cookie, "/admin/navigation/?badges=false", locale))
          .json()
          .groups.flatMap((group: { items: { key: string }[] }) => group.items)
          .map((item: { key: string }) => [item.key, item]),
      );
    const fa = (await items("fa")).get("commerce.shipping")!;
    expect(fa.label).toBe("ارسال");
    expect(fa.keywords).toEqual(expect.arrayContaining(["Shipping", "پیک", "courier"]));
    expect((await items("en")).get("commerce.shipping")!.keywords).toContain("ارسال");
    // The label itself is not repeated, and one without words of its own still has its other name.
    expect((await items("fa")).get("system.storage")!.keywords).toEqual(["Storage"]);
  });
});
