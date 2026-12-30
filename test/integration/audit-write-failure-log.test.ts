import { describe, expect, it, vi } from "vitest";
import type { FastifyBaseLogger } from "fastify";

vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));
const { AuditAction, recordAudit } = await import("../../src/services/audit/audit.service.js");
const { resetDatabase } = await import("../helpers/db.js");

/** What a refused audit write says in the log: which act was lost, never the row's own values. */
describe("recordAudit, a row the database refuses", () => {
  it.each([
    ["one Prisma refuses, whose error quotes the row", { targetType: 7 as never }],
    ["one PostgreSQL refuses", { targetType: "User", organizationId: "no-such-organisation" }],
  ])("🔴 %s", async (_name, wrong) => {
    await resetDatabase();
    const warn = vi.fn();
    await recordAudit(
      {
        actorId: null,
        action: AuditAction.UserDeactivate,
        targetId: "u1",
        metadata: { email: "ada@example.test", street: "12 Hidden Lane" },
        ...wrong,
      },
      { warn, error: vi.fn() } as unknown as FastifyBaseLogger,
    );
    expect(warn).toHaveBeenCalledTimes(1);
    const [context] = warn.mock.calls[0] as [Record<string, unknown>];
    const said = Object.values(context)
      .map((value) => (value instanceof Error ? `${value.message} ${value.stack}` : String(value)))
      .join(" ");
    expect(said).not.toMatch(/ada@example|Hidden Lane|no-such-organisation/);
    expect(context).toMatchObject({ action: AuditAction.UserDeactivate });
    expect(String(context.error)).toMatch(/^PrismaClient/);
  });
});
