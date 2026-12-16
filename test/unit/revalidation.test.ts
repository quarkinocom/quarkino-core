import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import { createHmac } from "node:crypto";
import { buildRevalidationPayload } from "../../src/services/content/revalidation.service.js";
import { signWebhookBody } from "../../src/lib/webhooks/sign.js";

// T16.5 — the pure revalidation payload builder + signature + worker send.

vi.mock("../../src/services/settings/workflow-settings.js", () => ({
  getRevalidationConfig: vi.fn(),
}));
const { getRevalidationConfig } = await import("../../src/services/settings/workflow-settings.js");
const { processRevalidation } =
  await import("../../src/lib/queue/workers/content-revalidation.worker.js");

describe("revalidation payload + signature (T16.5)", () => {
  it("de-duplicates paths and tags across the fan-out", () => {
    const payload = buildRevalidationPayload([
      { typeKey: "page", slug: "a" },
      { typeKey: "page", slug: "a" }, // dupe
      { typeKey: "page", slug: "b" },
      { typeKey: "product", slug: "x" },
    ]);
    expect(payload.paths).toEqual(["/page/a", "/page/b", "/product/x"]);
    expect(payload.tags).toEqual(["type:page", "type:product"]);
    expect(payload.at).toBeTruthy();
  });

  it("signs the body with HMAC-SHA256 verifiable by the shared secret", () => {
    const body = JSON.stringify({ paths: ["/page/a"] });
    const sig = signWebhookBody(body, "s3cr3t");
    const expected = createHmac("sha256", "s3cr3t").update(body).digest("hex");
    expect(sig).toBe(expected);
  });
});

/**
 * The worker's send, through the outbound boundary since #757.
 *
 * 🔴 These tests used to spy on `globalThis.fetch`. The worker no longer calls
 * it — it goes through `safeFetch` — so the spy was watching a path that no
 * longer exists, and the assertions would have passed against a function
 * nobody was calling. The gate's typecheck caught the config shape first; this
 * is the real repair.
 *
 * They now run against an actual local server, which also means they exercise
 * the private-network opt-out: 127.0.0.1 is refused by the boundary unless the
 * operator has said their storefront is internal, and every case here is about
 * a storefront that is.
 */
describe("revalidation worker send (T16.5)", () => {
  let server: Server;
  let port: number;
  let seen: { headers: Record<string, unknown>; body: string }[] = [];
  let status = 200;

  beforeAll(async () => {
    server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (c: Buffer) => chunks.push(c));
      request.on("end", () => {
        seen.push({ headers: request.headers, body: Buffer.concat(chunks).toString() });
        response.writeHead(status);
        response.end("");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as { port: number }).port;
  });
  afterAll(async () => new Promise<void>((resolve) => server.close(() => resolve())));

  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(getRevalidationConfig).mockReset();
    seen = [];
    status = 200;
  });

  const config = () => ({
    url: `http://127.0.0.1:${port}/api/revalidate`,
    secret: "k",
    // The operator's explicit claim that the storefront is internal (#757).
    // Without it the boundary refuses 127.0.0.1, which is the whole point of
    // the setting and is asserted in `outbound-configured-hosts.test.ts`.
    allowPrivateNetwork: true,
  });

  it("POSTs a signed body and resolves on 2xx", async () => {
    vi.mocked(getRevalidationConfig).mockResolvedValue(config());

    await processRevalidation({ data: { paths: ["/page/a"], tags: [], at: "t" } } as never);

    expect(seen).toHaveLength(1);
    expect(seen[0]!.headers["x-revalidate-signature"]).toMatch(/^sha256=/);
    expect(JSON.parse(seen[0]!.body).paths).toEqual(["/page/a"]);
  });

  it("throws on a non-2xx so the job retries / dead-letters", async () => {
    status = 500;
    vi.mocked(getRevalidationConfig).mockResolvedValue(config());
    await expect(processRevalidation({ data: { paths: ["/page/a"] } } as never)).rejects.toThrow(
      /500/,
    );
  });

  it("no-ops (no request) when the config is absent", async () => {
    vi.mocked(getRevalidationConfig).mockResolvedValue(null);
    await processRevalidation({ data: { paths: ["/page/a"] } } as never);
    expect(seen).toHaveLength(0);
  });
});
