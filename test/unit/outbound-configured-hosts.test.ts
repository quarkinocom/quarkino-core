import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const settings = vi.hoisted(() => ({ getRevalidationConfig: vi.fn() }));
vi.mock("../../src/services/settings/workflow-settings.js", () => settings);

const { isAddressAllowed, PRIVATE_NETWORK_ALLOWED } =
  await import("../../src/lib/http/ip-range.js");
const { isPolicyRefusal, OutboundRefusedError, safeFetch } =
  await import("../../src/lib/http/safe-fetch.js");
const { readSecurityOptIn } = await import("../../src/services/settings/security-opt-in.js");
const { processRevalidation } =
  await import("../../src/lib/queue/workers/content-revalidation.worker.js");
const { httpJsonTranslationProvider } =
  await import("../../src/services/automation/providers/http-json.provider.js");

/**
 * 🔒 The four configured hosts, now behind the boundary (#757).
 *
 * These were the interesting half of `RAW_FETCH_EXEMPTIONS`: an operator
 * supplies the URL, so an operator could point them at the cloud metadata
 * service and this server would fetch it from inside the network perimeter,
 * with the instance's own credentials as the ceiling.
 *
 * The three automation providers are refused unconditionally. The revalidation
 * webhook has a named setting, because a storefront beside this server is a
 * normal deployment — and the whole design of that setting is what the first
 * describe block below is about.
 */

describe("🔴 the opt-out is bounded, and the bound is the point", () => {
  const under = (address: string) => isAddressAllowed(address, PRIVATE_NETWORK_ALLOWED);

  it.each([
    ["10.0.0.5", "a sibling container"],
    ["192.168.1.40", "a box on the office LAN"],
    ["172.16.0.9", "a compose network"],
    ["127.0.0.1", "the same host"],
    ["::1", "the same host, over IPv6"],
  ])("permits %s — %s", (address) => {
    // These are the addresses a storefront deployed beside this server actually
    // has. Refusing them would silently stop revalidation on a deployment
    // nobody would call unusual.
    expect(under(address).allowed).toBe(true);
  });

  it("🔴 STILL refuses the cloud metadata service", () => {
    // The one that matters. A storefront is never at 169.254.169.254, so there
    // is no legitimate use to weigh against the risk — which is why this is not
    // reachable by any setting, on or off.
    expect(under("169.254.169.254").allowed).toBe(false);
    expect(under("169.254.169.254").reason).toBe("outbound.address_metadata");
    expect(under("::ffff:169.254.169.254").allowed).toBe(false);
  });

  it.each([
    ["169.254.1.1", "the rest of link-local"],
    ["224.0.0.1", "multicast"],
    ["255.255.255.255", "broadcast"],
    ["198.18.0.1", "benchmarking"],
    ["64:ff9b::a00:1", "NAT64 carrying a private address"],
  ])("still refuses %s — %s", (address) => {
    // Nobody serves a website from any of these. The opt-out says "my
    // storefront is internal", not "stop checking".
    expect(under(address).allowed).toBe(false);
  });

  it("leaves the public internet exactly as it was", () => {
    expect(under("8.8.8.8").allowed).toBe(true);
    expect(isAddressAllowed("8.8.8.8").allowed).toBe(true);
  });
});

describe("🔴 reading the opt-out — only `true` counts", () => {
  it("is off for everything that is not a literal true", () => {
    // 🔴 Found by a sabotage that PASSED: swapping `=== true` for `Boolean(…)`
    // broke nothing, because no test distinguished them. They differ exactly
    // where it matters — a `BOOLEAN` setting's stored JSON is whatever last
    // wrote it, and a form posting its checkboxes as strings stores the STRING
    // "false", which is truthy. That instance would silently switch the opt-out
    // on, having been told it was off, and nothing would report a difference.
    for (const value of [
      undefined,
      null,
      false,
      0,
      1,
      "",
      "false",
      "no",
      "off",
      "true",
      "TRUE",
      {},
      [],
    ]) {
      expect(readSecurityOptIn(value), JSON.stringify(value) ?? "undefined").toBe(false);
    }
  });

  it("is on only for the boolean the settings UI actually writes", () => {
    expect(readSecurityOptIn(true)).toBe(true);
  });
});

describe("the boundary's new capabilities", () => {
  let server: Server;
  let port: number;
  let seen: { method: string; body: string; headers: Record<string, unknown> }[] = [];
  let answer: (path: string) => { status: number; headers?: Record<string, string>; body?: string };

  beforeAll(async () => {
    server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (c: Buffer) => chunks.push(c));
      request.on("end", () => {
        seen.push({
          method: request.method ?? "",
          body: Buffer.concat(chunks).toString(),
          headers: request.headers,
        });
        const a = answer(request.url ?? "/");
        response.writeHead(a.status, a.headers ?? {});
        response.end(a.body ?? "");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as { port: number }).port;
  });
  afterAll(async () => new Promise<void>((resolve) => server.close(() => resolve())));

  const base = () => `http://127.0.0.1:${port}`;
  const opts = { allowPrivateNetwork: true } as const;

  it("posts a body and the headers the caller set", async () => {
    seen = [];
    answer = () => ({ status: 200, body: "{}" });
    await safeFetch(`${base()}/hook`, {
      ...opts,
      method: "POST",
      body: '{"paths":["/a"]}',
      headers: { "content-type": "application/json", "x-revalidate-signature": "sha256=abc" },
    });
    expect(seen[0]!.method).toBe("POST");
    expect(seen[0]!.body).toBe('{"paths":["/a"]}');
    expect(seen[0]!.headers["x-revalidate-signature"]).toBe("sha256=abc");
  });

  it("🔴 does not follow a redirect on a POST", async () => {
    seen = [];
    answer = (path) =>
      path === "/hook" ? { status: 307, headers: { location: "/elsewhere" } } : { status: 200 };

    const result = await safeFetch(`${base()}/hook`, { ...opts, method: "POST", body: "signed" });

    // The body carries an HMAC. Following the 3xx would hand a valid signature
    // to a host the TARGET chose rather than the operator — so the redirect is
    // reported as the status it is, and one request was made, not two.
    expect(result.status).toBe(307);
    expect(result.redirects).toBe(0);
    expect(seen).toHaveLength(1);
  });

  it("does not read the body unless asked, and truncates it at the cap when it is", async () => {
    answer = () => ({ status: 200, body: "y".repeat(4_000) });

    const silent = await safeFetch(`${base()}/big`, opts);
    // 🔒 The default. The link checker rides on this — a caller that only needs
    // to know whether a URL answers must not have the content available to store.
    expect(silent.body).toBeUndefined();
    expect(silent.bytesRead).toBe(4_000);

    const read = await safeFetch(`${base()}/big`, {
      ...opts,
      readBody: true,
      maxResponseBytes: 500,
    });
    // Asked for, bounded, and TRUNCATED rather than streamed: wanting the
    // answer must not let a hostile target fill a worker's memory.
    expect(read.body).toHaveLength(500);
    expect(read.bytesRead).toBe(500);
  });
});

describe("🔒 the revalidation webhook", () => {
  let server: Server;
  let port: number;
  let status = 200;

  beforeAll(async () => {
    server = createServer((_request, response) => {
      response.writeHead(status);
      response.end("");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as { port: number }).port;
  });
  afterAll(async () => new Promise<void>((resolve) => server.close(() => resolve())));

  const job = { data: { paths: ["/a"] } } as never;

  it("🔴 refuses a private target with the setting OFF, and names the setting", async () => {
    settings.getRevalidationConfig.mockResolvedValue({
      url: `http://127.0.0.1:${port}/revalidate`,
      secret: "s3cret",
      allowPrivateNetwork: false,
    });

    // An operator whose revalidation stopped must not have to guess why.
    // "Refused by policy" and "the frontend is down" are different problems
    // with different fixes, and one of them is a checkbox.
    await expect(processRevalidation(job)).rejects.toThrow(
      /refused by policy.*revalidate_allow_private_network/s,
    );
  });

  it("reaches it with the setting ON", async () => {
    status = 200;
    settings.getRevalidationConfig.mockResolvedValue({
      url: `http://127.0.0.1:${port}/revalidate`,
      secret: "s3cret",
      allowPrivateNetwork: true,
    });
    await expect(processRevalidation(job)).resolves.toBeUndefined();
  });

  it("🔴 the metadata service is refused even with the setting ON", async () => {
    settings.getRevalidationConfig.mockResolvedValue({
      url: "http://169.254.169.254/latest/meta-data/",
      secret: "s3cret",
      allowPrivateNetwork: true,
    });
    // The setting says "my storefront is internal". It does not, and must never,
    // say "fetch the credentials endpoint".
    await expect(processRevalidation(job)).rejects.toThrow(/address_metadata/);
  });
});

/**
 * 🔴 Policy versus unreachable, exhaustively — the judgement all five callers make.
 *
 * Found by a sabotage that PASSED: adding `allowPrivateNetwork: true` to a
 * provider broke no test, because `10.0.0.5` then reached the socket and failed
 * with `outbound.network_error` — which is ALSO an `OutboundRefusedError`. The
 * catch reported a vendor that was merely unreachable as "refused by policy"
 * and classified it permanent, stopping the job from retrying something that
 * would have worked next time.
 *
 * It is tested here, on the predicate, rather than through a provider: the
 * providers refuse loopback with no opt-out, so **no local server can be used
 * to exercise them at all**. That is a real consequence of the design and not a
 * gap — the thing worth asserting is the classification, and it now lives in
 * exactly one place.
 */
describe("🔴 isPolicyRefusal — which failures are OURS", () => {
  const POLICY = [
    "outbound.address_loopback",
    "outbound.address_private",
    "outbound.address_link_local",
    "outbound.address_metadata",
    "outbound.address_reserved",
    "outbound.address_unparseable",
    "outbound.scheme_not_allowed",
    "outbound.url_malformed",
    "outbound.too_many_redirects",
    "outbound.redirect_without_location",
  ] as const;

  const NOT_POLICY = ["outbound.network_error", "outbound.timeout"] as const;

  it.each(POLICY)("%s is a policy refusal — retrying will refuse again", (reason) => {
    expect(isPolicyRefusal(new OutboundRefusedError(reason, "http://x.example/"))).toBe(true);
  });

  it.each(NOT_POLICY)("%s is the target failing, not us", (reason) => {
    // The ordinary transient failure. Calling it a policy refusal tells an
    // operator their endpoint was refused when it was merely down, and stops
    // the job retrying.
    expect(isPolicyRefusal(new OutboundRefusedError(reason, "http://x.example/"))).toBe(false);
  });

  it("is false for anything that is not a refusal at all", () => {
    expect(isPolicyRefusal(new Error("boom"))).toBe(false);
    expect(isPolicyRefusal(null)).toBe(false);
  });

  it("🔴 covers EVERY declared refusal — a new one must be classified deliberately", () => {
    // Without this, a refusal reason added later falls silently onto the policy
    // side by default, and the first person to notice is an operator told their
    // vendor refused them.
    const source = readFileSync(
      new URL("../../src/lib/http/safe-fetch.ts", import.meta.url).pathname,
      "utf8",
    );
    const block = source.slice(
      source.indexOf("export type OutboundRefusal ="),
      source.indexOf(";", source.indexOf("export type OutboundRefusal =")),
    );
    const own = [...block.matchAll(/"(outbound\.[a-z_]+)"/g)].map((m) => m[1]!);
    const inherited = [
      ...readFileSync(new URL("../../src/lib/http/ip-range.ts", import.meta.url).pathname, "utf8")
        .slice(0, 2_000)
        .matchAll(/"(outbound\.address_[a-z_]+)"/g),
    ].map((m) => m[1]!);

    const declared = [...new Set([...own, ...inherited])].sort();
    const classified = [...POLICY, ...NOT_POLICY].sort();
    expect(declared, "classify it in POLICY or NOT_POLICY in this file").toEqual(classified);
    expect(declared.length).toBeGreaterThan(10);
  });
});

describe("🔒 the automation providers", () => {
  const context = (endpoint: string) =>
    ({
      settings: { endpoint },
      credentials: { apiKey: "k" },
    }) as never;

  const input = {
    sourceLocale: "en",
    targetLocale: "fa",
    items: [{ key: "title", text: "Hello", format: "text" }],
  } as never;

  it("refuses a configured endpoint on a private address, with NO opt-out", async () => {
    // Unlike the webhook, there is no setting here: an automation endpoint on a
    // private network is not a supported deployment, so the boundary is
    // unconditional and there is nothing for an operator to switch off.
    await expect(
      httpJsonTranslationProvider.translate(input, context("http://169.254.169.254/translate")),
    ).rejects.toThrow(/refused by policy/);
    await expect(
      httpJsonTranslationProvider.translate(input, context("http://10.0.0.5/translate")),
    ).rejects.toThrow(/refused by policy/);
  });

  it("🔴 classifies a policy refusal as invalid_request, never as transient", async () => {
    // Retrying will refuse again. Calling it transient would burn the job's
    // whole retry budget against a decision that is not going to change.
    await expect(
      httpJsonTranslationProvider.translate(input, context("http://169.254.169.254/translate")),
    ).rejects.toMatchObject({ errorClass: "invalid_request" });
  });
});
