import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { asBareAdmin, asUser } from "../../helpers/actors.js";
import { expectError } from "../../helpers/contract.js";

const { buildApp } = await import("../../../src/app.js");
const { resetDatabase } = await import("../../helpers/db.js");
const { keyExists } = await import("../../../src/i18n/message-catalog.js");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
});

describe("GET /admin/field-metadata/option-sources — #146: the lists optionsFrom may name", () => {
  it("🔴 F-146.4: lists every composed source, with a name that exists in both languages", async () => {
    const admin = await asBareAdmin(app);
    const res = await app.inject({
      method: "GET",
      url: "/admin/field-metadata/option-sources",
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode, res.body).toBe(200);
    const items = res.json().items as { key: string; labelKey: string | null }[];
    const lineKind = items.find((item) => item.key === "commerce.order.lineKind");
    expect(lineKind, "the product kinds source is listed").toBeDefined();
    for (const locale of ["en", "fa"]) {
      expect(keyExists(lineKind!.labelKey!, locale), `${lineKind!.labelKey} in ${locale}`).toBe(
        true,
      );
    }
    // Each listed key is one the field write accepts in `optionsFrom`.
    const { getFieldOptionSource } = await import("../../../src/services/fields/option-sources.js");
    for (const item of items) expect(getFieldOptionSource(item.key)).toBeDefined();
  });

  it("401 — no cookie", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/admin/field-metadata/option-sources",
    });
    expectError(res, 401);
  });

  it("403 — a customer is not an operator", async () => {
    const me = await asUser(app);
    const res = await app.inject({
      method: "GET",
      url: "/admin/field-metadata/option-sources",
      headers: { cookie: me.cookie },
    });
    expect(res.statusCode).toBe(403);
  });
});
