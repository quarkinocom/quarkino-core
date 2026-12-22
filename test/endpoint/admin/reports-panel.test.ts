import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { expectFieldValidationError } = await import("../../helpers/contract.js");

/**
 * The reports and the dashboard, as the admin panel reads them (#134).
 *   GET /admin/reports/{key} → docs/endpoints/scenarios/admin-reports/GET_admin_reports_key.md
 */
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

const get = (url: string) => app.inject({ method: "GET", url, headers: { cookie } });

describe("GET /admin/reports/{key} — #134: a reversed range is a 422 naming the range", () => {
  it("🔴 #134: from after to answers 422 on `from`, with both days in the message", async () => {
    const res = await get("/admin/reports/tax.vat_by_period?from=2026-06-10&to=2026-05-01");
    const envelope = expectFieldValidationError(res, "from");
    expect(JSON.stringify(envelope)).toContain("2026-06-10");
    expect(JSON.stringify(envelope)).toContain("2026-05-01");
  });

  it("#134: the same day on both ends is a one-day window, not a refusal", async () => {
    const res = await get("/admin/reports/tax.vat_by_period?from=2026-05-01&to=2026-05-01");
    expect(res.statusCode, res.body).toBe(200);
  });

  it("#134: the CSV run refuses the reversed range the same way", async () => {
    const res = await get(
      "/admin/reports/tax.vat_by_period?from=2026-06-10&to=2026-05-01&format=csv",
    );
    expectFieldValidationError(res, "from");
  });
});
