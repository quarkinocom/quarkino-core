import { describe, expect, it, vi } from "vitest";

// AC(4): a failed audit write must never throw — the privileged action it
// records has already succeeded, so audit is strictly best-effort.
const mockRepo = vi.hoisted(() => ({ createAuditLog: vi.fn(), listAuditLogs: vi.fn() }));
vi.mock("../../repositories/audit/audit-log.repository.js", () => mockRepo);

const { recordAudit } = await import("./audit.service.js");

describe("recordAudit (best-effort)", () => {
  it("resolves even when the underlying write throws", async () => {
    mockRepo.createAuditLog.mockRejectedValueOnce(new Error("db down"));
    const warn = vi.fn();

    await expect(
      recordAudit({ actorId: "a1", action: "user.delete", targetType: "user", targetId: "u1" }, {
        warn,
      } as never),
    ).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledOnce();
  });

  it("writes through on the happy path", async () => {
    mockRepo.createAuditLog.mockResolvedValueOnce({});
    await recordAudit({ action: "setting.update", targetType: "setting", targetId: "site_title" });
    expect(mockRepo.createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "setting.update", targetId: "site_title" }),
    );
  });
});
