import { describe, expect, it, vi } from "vitest";
import { closeOpenConnections, trackConnection } from "../../src/lib/open-connections.js";

/** What a `quarkino` command closes when it ends (M74 T74.6). */
describe("open connections", () => {
  it("closes each one tracked, once", async () => {
    const first = vi.fn().mockResolvedValue(undefined);
    const second = vi.fn().mockResolvedValue(undefined);
    trackConnection(first);
    trackConnection(second);
    await closeOpenConnections();
    await closeOpenConnections();
    expect(first).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledOnce();
  });

  it("forgets one closed by its owner", async () => {
    const close = vi.fn().mockResolvedValue(undefined);
    const forget = trackConnection(close);
    forget();
    await closeOpenConnections();
    expect(close).not.toHaveBeenCalled();
  });

  it("closes the rest when one fails to close", async () => {
    const failing = vi.fn().mockRejectedValue(new Error("already gone"));
    const after = vi.fn().mockResolvedValue(undefined);
    trackConnection(failing);
    trackConnection(after);
    await expect(closeOpenConnections()).resolves.toBeUndefined();
    expect(after).toHaveBeenCalledOnce();
  });
});
