import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

vi.mock("../../../src/lib/queue/queues.js", async () =>
  (await import("../../helpers/queue-mocks.js")).makeQueueMocks(),
);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asUser } = await import("../../helpers/actors.js");

/**
 * What a refusal says to the person who reads it (#362): the words of the form,
 * in their language. A code word put into a sentence by a placeholder is seen
 * by no check of the catalogue, so each kind of it is read here from a request.
 */
describe("a refusal speaks to the person who reads it (#362)", () => {
  let app: FastifyInstance;
  let cookie: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    cookie = (await asAdmin(app)).cookie;
  });

  const refused = async (
    url: string,
    payload: object,
    { language = "fa", method = "POST" as "POST" | "PATCH", as = cookie } = {},
  ) => {
    const res = await app.inject({
      method,
      url,
      headers: { cookie: as, "accept-language": language },
      payload,
    });
    expect(res.statusCode, res.body).toBeGreaterThanOrEqual(400);
    return res.json().error as {
      key: string;
      message: string;
      details: {
        fields: Record<string, string>;
        fieldKeys: Record<string, string>;
        fieldParams: Record<string, unknown>;
      };
    };
  };

  const shipping = (rules: unknown[], language?: string) =>
    refused(
      "/admin/shipping/methods",
      { key: "m1", title: "M", rules },
      language ? { language } : {},
    );

  it("names a shipping rule by its label and place, and its field by its label", async () => {
    const rules = [
      { type: "flat", config: { amountMinor: 500 } },
      { type: "flat", config: {} },
    ];
    const fa = await shipping(rules);
    expect(fa.details.fields.rules).toBe("قاعدهٔ 2 («هزینهٔ ثابت»): «هزینه» لازم است.");
    // What a client reads is what it was: counted from zero, and by key.
    expect(fa.details.fieldKeys).toEqual({ rules: "shipping.rule_field_required" });
    expect(fa.details.fieldParams).toEqual({
      rules: { index: 1, type: "flat", field: "amountMinor" },
    });
    expect((await shipping(rules, "en")).details.fields.rules).toBe(
      "Rule 2 (“Flat fee”): “Fee” is required.",
    );
  });

  it("names a shipping tier by its row, and an unknown setting as it was sent", async () => {
    const tiers = [{ upToGrams: 100, amountMinor: 5 }, { amountMinor: 1.5 }];
    expect(
      (await shipping([{ type: "tiered_by_weight", config: { tiers } }])).details.fields.rules,
    ).toBe(
      "قاعدهٔ 1 («هزینه بر پایهٔ وزن سبد»): «هزینه» در ردیف 2 از «پله‌ها» باید عددی صحیح و صفر یا بیشتر باشد.",
    );
    expect(
      (await shipping([{ type: "flat", config: { amountMinor: 5, nope: 1 } }], "en")).details.fields
        .rules,
    ).toBe("Rule 1 (“Flat fee”): it has no setting “nope”.");
  });

  it("says a coupon rule's problem in the reader's language, above the fields and at the setting", async () => {
    const rules = [{ type: "PERCENTAGE", config: { percent: 120 } }];
    const error = await refused("/admin/coupons", { code: "A1", rules });
    const said = error.details.fields["rules[0].config.percent"]!;
    expect(said).toBe("«درصد تخفیف» باید عدد صحیحی بین 0 و 100 باشد.");
    expect(error.message).toBe(`قانون 1 («درصد تخفیف»): ${said}`);
    expect(error.details.fieldParams).toEqual({
      "rules[0].config.percent": {
        field: "percent",
        min: 0,
        max: 100,
        index: 0,
        type: "PERCENTAGE",
      },
    });
  });

  it("names a choice of a coupon setting in words", async () => {
    const rules = [{ type: "USAGE_LIMIT", config: { maxTotal: 1, scope: "nowhere" } }];
    const error = await refused("/admin/coupons", { code: "A2", rules }, { language: "en" });
    expect(error.message).toBe(
      "Rule 1 (“Usage limit”): “Counted across” must be one of: " +
        "this code alone and every code of the promotion.",
    );
  });

  it("says why a draft cannot be published in the reader's language", async () => {
    const draftRules = [{ type: "COUNTRY", config: {} }];
    const made = await app.inject({
      method: "POST",
      url: "/admin/coupon-rulebooks",
      headers: { cookie },
      payload: { name: "R", draftRules },
    });
    expect(made.statusCode, made.body).toBe(201);
    const error = await refused(
      `/admin/coupon-rulebooks/${made.json().rulebook.id as string}/publish`,
      {},
    );
    expect(error.key).toBe("coupon.rulebook_draft_invalid");
    expect(error.message).toBe(
      "این پیش‌نویس قابل انتشار نیست: قانون 1 («کشور»): " +
        "دست‌کم یک کشور را برای پذیرفتن یا کنارگذاشتن انتخاب کنید.",
    );
  });

  it("names the kind of a collection's member and of a menu's link", async () => {
    const collection = await prisma.collection.create({
      data: { key: "rail", title: "Rail", organizationId: "org_root" },
    });
    const member = await refused(`/admin/collections/${collection.id}/items`, {
      memberType: "entry",
      memberId: "nobody",
    });
    expect(member.message).toBe("نوشته‌ای که انتخاب کردید دیگر وجود ندارد.");
    expect(member.details.fields.memberId).toBe(member.message);

    const menu = await prisma.menu.create({ data: { slug: "main", name: "Main" } });
    const link = await refused(`/admin/menus/${menu.id}/items`, {
      label: "Home",
      linkType: "EXTERNAL",
    });
    expect(link.message).toBe("پیوند بیرونی به نشانی نیاز دارد. بنویسید به کجا برود.");
    expect(link.details.fields.href).toBe(link.message);
  });

  it("gives the reason a mandatory group stays on, beside the switch and in the refusal", async () => {
    const me = await asUser(app);
    const error = await refused(
      "/me/notification-preferences",
      { preferences: [{ groupKey: "account_security", channelKind: "email", enabled: false }] },
      { method: "PATCH", as: me.cookie },
    );
    expect(error.details.fields["preferences.0.enabled"]).toMatch(
      /^این گروه را نمی‌توان خاموش کرد\. کدهای ورود و هشدارهای حساب شما را می‌رساند/,
    );
    const read = await app.inject({
      method: "GET",
      url: "/me/notification-preferences",
      headers: { cookie: me.cookie, "accept-language": "fa" },
    });
    const group = (read.json().groups as { key: string; mandatoryReason: string | null }[]).find(
      ({ key }) => key === "account_security",
    );
    expect(group!.mandatoryReason).toMatch(/^کدهای ورود و هشدارهای حساب شما را می‌رساند/);
  });

  it("names what holds a currency, with a count of each", async () => {
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true } as never,
    });
    const error = await refused(
      "/admin/currencies/EUR",
      { isActive: false },
      { method: "PATCH", language: "fa" },
    );
    expect(error.key).toBe("currency.in_use");
    expect(error.message).toBe(
      "ارز «EUR» هنوز در کار است: ارز پیش‌فرض. ابتدا آن‌ها را تغییر دهید.",
    );
    expect(error.details).toEqual({ uses: [{ use: "default", count: 1 }] });
  });
});
