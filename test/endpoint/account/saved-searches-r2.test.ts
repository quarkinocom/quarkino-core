import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

import { buildApp } from "../../../src/app.js";
import { prisma, resetDatabase } from "../../helpers/db.js";
import { asUser } from "../../helpers/actors.js";
import { generateStorefrontKey } from "../../../src/services/organization/storefront-key.service.js";

/** Round 2 of the saved searches (#15): F-445, F-446. */
describe("GET /me/saved-searches/{id}/run — F-445, F-446: the run reads where the listing was kept from", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
  });

  const uid = () => Math.random().toString(36).slice(2, 8);

  async function world() {
    const type = await prisma.contentType.create({
      data: { key: "journal", name: "Journal", kind: "COLLECTION", isRoutable: true },
    });
    const orgA = await prisma.organization.create({ data: { key: `a-${uid()}`, name: "A" } });
    const orgB = await prisma.organization.create({ data: { key: `b-${uid()}`, name: "B" } });
    const keyA = await prisma.storefrontKey.create({
      data: { organizationId: orgA.id, key: generateStorefrontKey(), label: "A" },
    });
    const entry = (slug: string, organizationId: string, locale = "en") =>
      prisma.entry.create({
        data: {
          contentTypeId: type.id,
          organizationId,
          title: slug,
          slug,
          urlEncode: slug,
          locale,
          status: "PUBLISHED",
          publishedAt: new Date(),
          data: {},
        },
      });
    return {
      type,
      keyA: keyA.key,
      a: await entry("alpha", orgA.id),
      b: await entry("beta", orgB.id),
      aFa: await entry("alpha-fa", orgA.id, "fa"),
    };
  }

  async function savedRun(cookie: string, userId: string, query = "", headers = {}) {
    const saved = await prisma.savedSearch.create({
      data: { userId, name: `s-${uid()}`, typeKey: "journal", filters: {} },
    });
    return app.inject({
      method: "GET",
      url: `/me/saved-searches/${saved.id}/run${query}`,
      headers: { cookie, ...headers },
    });
  }
  const slugs = (res: { json: () => { entries: { slug: string }[] } }) =>
    res
      .json()
      .entries.map((e) => e.slug)
      .sort();

  it("🔴 F-445: a run on organisation A's storefront leaves out organisation B's entries", async () => {
    const { keyA } = await world();
    const user = await asUser(app);
    const res = await savedRun(user.cookie, user.id, "", { "x-storefront-key": keyA });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(slugs(res)).toEqual(["alpha"]);
  });

  it("🔴 F-446: a run answers in the request's language only", async () => {
    await world();
    const user = await asUser(app);
    const fa = await savedRun(user.cookie, user.id, "", { "accept-language": "fa" });
    expect(slugs(fa)).toEqual(["alpha-fa"]);
    const en = await savedRun(user.cookie, user.id, "", { "accept-language": "en" });
    expect(slugs(en)).toEqual(["alpha", "beta"]);
  });
});
