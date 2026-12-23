import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { asAdmin, asAdminWithout, asOperatorIn } from "../../helpers/actors.js";
import { expectError, expectValidationError } from "../../helpers/contract.js";

/**
 * `GET /admin/i18n/locales/impact?default=` (D-012 D): what making a language
 * the default would leave without a fallback. A content read with no sister
 * in the requested language falls back to the default's sister, so a group
 * with none in the new default falls back to nothing. Advisory: the write
 * does not refuse on it.
 *
 * The count is instance-wide (the default is every organisation's) and counts
 * only live rows: a sister in the trash is no fallback.
 */

vi.mock("../../../src/lib/queue/queues.js", () => ({
  transactionalEmailQueue: { add: vi.fn() },
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { bustLocaleConfig } = await import("../../../src/services/i18n/locale-settings.js");

const URL = "/admin/i18n/locales/impact";
const uid = () => randomUUID().slice(0, 8);

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await bustLocaleConfig();
});

const get = (cookie: string | undefined, query: string, headers: Record<string, string> = {}) =>
  app.inject({
    method: "GET",
    url: `${URL}${query}`,
    headers: { ...(cookie ? { cookie } : {}), ...headers },
  });

async function group(locales: string[], extra: { deletedFa?: boolean } = {}) {
  const type = await prisma.contentType.create({
    data: { key: `ct-${uid()}`, name: "CT", kind: "COLLECTION" },
  });
  const translationGroupId = `g-${uid()}`;
  for (const locale of locales) {
    await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: `Entry ${uid()}`,
        slug: `e-${uid()}`,
        locale,
        translationGroupId,
        data: {},
        ...(extra.deletedFa && locale === "fa" ? { deletedAt: new Date() } : {}),
      },
    });
  }
}

interface Impact {
  locale: string;
  isDefault: boolean;
  enabled: boolean;
  types: { entityType: string; groups: number | null; withoutLocale: number | null }[];
}

describe("GET /admin/i18n/locales/impact — what a new default leaves without a fallback", () => {
  it("🔴 S1 200 — counts the groups with no live row in the language", async () => {
    await group(["en", "fa"]);
    await group(["en"]);
    await group(["en", "fa"], { deletedFa: true });
    const developer = await asAdmin(app, ["locales:manage"]);
    const res = await get(developer.cookie, "?default=fa");
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    const body = res.json<Impact>();
    expect(body).toMatchObject({ locale: "fa", isDefault: false, enabled: true });
    expect(body.types.find((row) => row.entityType === "entry")).toEqual({
      entityType: "entry",
      groups: 3,
      withoutLocale: 2,
    });
  });

  it("S2 200 — the current default: nothing changes, and an empty instance counts zero", async () => {
    const developer = await asAdmin(app, ["locales:manage"]);
    const body = (await get(developer.cookie, "?default=en")).json<Impact>();
    expect(body).toMatchObject({ locale: "en", isDefault: true, enabled: true });
    expect(body.types.find((row) => row.entityType === "entry")).toEqual({
      entityType: "entry",
      groups: 0,
      withoutLocale: 0,
    });
  });

  it("S3 422 — a language this build does not know; 400 — no language at all", async () => {
    const developer = await asAdmin(app, ["locales:manage"]);
    expect(expectError(await get(developer.cookie, "?default=xx"), 422).key).toBe(
      "settings.locales_unknown",
    );
    expectValidationError(await get(developer.cookie, ""), "default");
  });

  it("S4 401 — no session", async () => {
    expect((await get(undefined, "?default=fa")).statusCode).toBe(401);
  });

  it("🔒 S5 403 — without locales:manage, or acting inside a company", async () => {
    const operator = await asAdminWithout(app, "locales:manage");
    expectError(await get(operator.cookie, "?default=fa"), 403, "FORBIDDEN");
    const company = await prisma.organization.create({ data: { key: "tenant", name: "Tenant" } });
    const tenant = await asOperatorIn(app, company, ["locales:manage"]);
    expect(expectError(await get(tenant.cookie, "?default=fa", tenant.headers), 403).key).toBe(
      "locale.instance_only",
    );
  });
});
