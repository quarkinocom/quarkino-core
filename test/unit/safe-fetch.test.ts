import { readFileSync, readdirSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  MAX_RESPONSE_BYTES,
  OutboundRefusedError,
  safeFetch,
} from "../../src/lib/http/safe-fetch.js";
import { DENIED_IPV4, DENIED_IPV6 } from "../../src/lib/http/ip-range.js";
import { withoutComments as stripComments } from "../endpoint/_meta/org-scope-predicates.js";

/**
 * 🔒 The outbound boundary (M65 T65.5, #503).
 *
 * Three claims, and the middle one is the reason this file needs a real server
 * rather than a mock:
 *
 *   - a hostname resolving into a refused range is refused, AFTER resolution
 *     and never by inspecting the string (AC 1);
 *   - a REDIRECT into such a range is refused on that hop (AC 2);
 *   - no raw `fetch` to a variable host exists outside this module (AC 5).
 *
 * ## Why AC 2's test narrows the range table
 *
 * Proving "the check runs on every hop" needs a first hop that is ALLOWED and a
 * second that is not — and every address a test can actually listen on
 * (127.0.0.1) is in the real table. So the table is what varies: the first hop
 * runs against a table containing only the link-local ranges, which lets
 * 127.0.0.1 through, and the redirect target is `169.254.169.254`, which that
 * table still refuses. The ranges themselves are covered by their own corpus in
 * `ip-range.test.ts` at forty addresses rather than at the one an HTTP test can
 * reach, and a structural test below asserts no `src/` file passes this option.
 */

/** A table that refuses ONLY link-local, so a loopback test server is reachable. */
const LINK_LOCAL_ONLY = {
  v4: DENIED_IPV4.filter((range) => range.reason !== "outbound.address_loopback"),
  v6: DENIED_IPV6.filter((range) => range.reason !== "outbound.address_loopback"),
};

describe("🔒 the address check (AC 1)", () => {
  const refusalOf = async (url: string) => {
    try {
      await safeFetch(url, { timeoutMs: 2_000 });
      return "allowed";
    } catch (error) {
      if (error instanceof OutboundRefusedError) return error.reason;
      throw error;
    }
  };

  it("refuses a HOSTNAME that resolves to loopback", async () => {
    // `localhost` is a real hostname, resolved through the real resolver, and
    // it lands on 127.0.0.1. Nothing about the string says so — which is the
    // point: the refusal is a fact about the ADDRESS.
    expect(await refusalOf("http://localhost:1/")).toBe("outbound.address_loopback");
  });

  it("refuses the cloud metadata address, by its own reason", async () => {
    // 169.254.169.254 hands out credentials to anything asking from inside the
    // machine. It is the single most valuable target of this attack.
    expect(await refusalOf("http://169.254.169.254/latest/meta-data/")).toBe(
      "outbound.address_metadata",
    );
  });

  it("refuses a private address written literally", async () => {
    expect(await refusalOf("http://10.0.0.1/")).toBe("outbound.address_private");
    expect(await refusalOf("http://192.168.0.1/")).toBe("outbound.address_private");
  });

  it("refuses a scheme this process does not navigate (AC 3)", async () => {
    for (const url of ["file:///etc/passwd", "gopher://x/", "ftp://x/"]) {
      expect(await refusalOf(url)).toBe("outbound.scheme_not_allowed");
    }
  });

  it("refuses a URL that is not one", async () => {
    expect(await refusalOf("not a url")).toBe("outbound.url_malformed");
  });
});

describe("🔒 the boundary against a real server", () => {
  let server: Server;
  let port: number;
  /** What the next request to `/` should answer. Set per test. */
  /** `null` means "never answer", which is what a timeout needs to be tested against. */
  let handler: (
    path: string,
  ) => { status: number; headers?: Record<string, string>; body?: string } | null;

  beforeAll(async () => {
    server = createServer((request, response) => {
      const answer = handler(request.url ?? "/");
      if (answer === null) return;
      response.writeHead(answer.status, answer.headers ?? {});
      response.end(answer.body ?? "");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as { port: number }).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const base = () => `http://127.0.0.1:${port}`;

  it("fetches an allowed target and reports the status rather than judging it", async () => {
    handler = () => ({ status: 404 });
    const result = await safeFetch(`${base()}/gone`, { deniedRanges: LINK_LOCAL_ONLY });
    // A 404 is an ANSWER, not a refusal. The two are different facts and an
    // operator acts differently on each.
    expect(result.status).toBe(404);
    expect(result.redirects).toBe(0);
  });

  it("hands back a Retry-After, and no other header (#1246)", async () => {
    handler = () => ({ status: 429, headers: { "retry-after": "120", "x-other": "kept out" } });
    const asked = await safeFetch(`${base()}/slow`, {
      method: "POST",
      body: "{}",
      deniedRanges: LINK_LOCAL_ONLY,
    });
    expect(asked).toMatchObject({ status: 429, retryAfter: "120" });
    expect(Object.keys(asked).sort()).toEqual(
      ["bytesRead", "redirects", "retryAfter", "status", "url"].sort(),
    );
    handler = () => ({ status: 503 });
    const silent = await safeFetch(`${base()}/down`, { deniedRanges: LINK_LOCAL_ONLY });
    expect("retryAfter" in silent).toBe(false);
  });

  it("🔴 refuses a REDIRECT into a denied range, on that hop (AC 2)", async () => {
    handler = () => ({
      status: 302,
      headers: { location: "http://169.254.169.254/latest/meta-data/" },
    });

    // The first hop is public as far as this table is concerned and succeeds.
    // One check before the first request would have passed it and then followed
    // the redirect straight into the metadata service.
    await expect(safeFetch(`${base()}/go`, { deniedRanges: LINK_LOCAL_ONLY })).rejects.toThrow(
      /address_metadata/,
    );
  });

  it("follows an allowed redirect and says how many hops it took", async () => {
    handler = (path) =>
      path === "/one" ? { status: 302, headers: { location: "/two" } } : { status: 200 };
    const result = await safeFetch(`${base()}/one`, { deniedRanges: LINK_LOCAL_ONLY });
    expect(result.status).toBe(200);
    expect(result.redirects).toBe(1);
    expect(result.url).toContain("/two");
  });

  it("bounds the redirect chain (AC 4)", async () => {
    handler = () => ({ status: 302, headers: { location: "/loop" } });
    await expect(
      safeFetch(`${base()}/loop`, { deniedRanges: LINK_LOCAL_ONLY, maxRedirects: 2 }),
    ).rejects.toThrow(/too_many_redirects/);
  });

  it("refuses a redirect with nowhere to go", async () => {
    handler = () => ({ status: 302 });
    await expect(safeFetch(`${base()}/nowhere`, { deniedRanges: LINK_LOCAL_ONLY })).rejects.toThrow(
      /redirect_without_location/,
    );
  });

  it("stops reading at the response cap (AC 4)", async () => {
    handler = () => ({ status: 200, body: "x".repeat(5_000) });
    const result = await safeFetch(`${base()}/big`, {
      deniedRanges: LINK_LOCAL_ONLY,
      maxResponseBytes: 1_000,
    });
    // One hostile target must not be able to hold a worker or fill a disk. The
    // bytes are counted and discarded — never accumulated.
    expect(result.bytesRead).toBeLessThanOrEqual(1_000);
    expect(MAX_RESPONSE_BYTES).toBeGreaterThan(0);
  });

  it("gives up on a target that never answers (AC 4)", async () => {
    // The server accepts the connection and then says nothing at all — a
    // refused port would be an error, and the case worth bounding is the one
    // where the target holds the socket open forever.
    handler = () => null;
    await expect(
      safeFetch(`${base()}/hang`, { deniedRanges: LINK_LOCAL_ONLY, timeoutMs: 300 }),
    ).rejects.toThrow(/outbound\.timeout/);
  });
});

// -----------------------------------------------------------------------------
// 🔴 AC 5 — the boundary is durable rather than a habit.
// -----------------------------------------------------------------------------

const SRC = new URL("../../src/", import.meta.url).pathname;

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, item.name);
    if (item.isDirectory()) {
      if (item.name === "generated") continue;
      sourceFiles(path, out);
    } else if (item.name.endsWith(".ts") && !item.name.endsWith(".test.ts")) {
      out.push(path);
    }
  }
  return out;
}

/** Comments do not call anything — see `canonical-url.test.ts` for why this matters. */
const withoutComments = stripComments;

/**
 * Every raw `fetch` that exists today, with the reason it is not routed through
 * `safeFetch`.
 *
 * 🔴 **The breakdown said "nothing in this codebase makes outbound HTTP to
 * arbitrary hosts today". Reading the tree found ten call sites**, four of them
 * to a host an operator configures. That is what this registry is: the list is
 * visible, it shrinks deliberately, and nothing can be added to it by accident.
 *
 * Every entry here is a **compiled-in host**: the address is a constant, or one
 * of a closed set chosen in code, so no input can steer it. That is the only
 * reason this list accepts.
 *
 * ✅ **The four CONFIGURED hosts are gone** (#757, M66 lane). They were the
 * interesting half of this list — an operator supplied the URL, so an operator
 * could point them at the metadata service — and they now go through
 * `safeFetch` like everything else. The revalidation webhook keeps working on a
 * private network through a named setting rather than through an exemption
 * here, which is the difference between a bounded permission and a hole.
 */
const RAW_FETCH_EXEMPTIONS: Readonly<Record<string, string>> = {
  "cli/doctor.ts":
    "the operator's own address: `quarkino doctor` reads the real-time probe at the instance's " +
    "`PUBLIC_APP_URL`, from the environment of whoever runs the command (M81 T81.4). No request " +
    "steers it, and the boundary would refuse the loopback and private addresses a doctor run " +
    "on the host is there to reach.",
  "services/chat-bots/transport.ts":
    "compiled-in hosts: a messenger's bot API is the dialect's constant (`dialects.ts`), chosen " +
    "by a channel's `dialect` among the two the module ships and never typed by an operator " +
    "(M81 T81.16). The token rides in the path, which is why the URL is built in one place.",
  "services/commerce/tax/vies.provider.ts":
    "compiled-in host: the EU VIES endpoint is a module constant.",
  "services/currency/rates/ecb.provider.ts":
    "compiled-in host: the ECB reference-rate feed is a module constant.",
  "lib/stripe/stripe.ts": "compiled-in host: the Stripe API base is a module constant.",
  "services/notifications/providers/push-fcm.provider.ts":
    "compiled-in hosts: the token endpoint and the FCM API base are module constants; the " +
    "project id is a path segment held to Firebase's own form.",
  "services/notifications/providers/sms-ippanel.provider.ts":
    "compiled-in host: the IPPanel Edge API base is a module constant, and deliberately not a " +
    "config field; only the path varies.",
  "services/notifications/providers/sms-twilio.provider.ts":
    "compiled-in host: the Twilio API base is a module constant; only the account path varies.",
  "services/wallet/stores/cafebazaar.receipt-provider.ts":
    "compiled-in host: the store's developer API base is a module constant, and deliberately " +
    "not a setting; only the path varies.",
  "services/payments/providers/iran/transport.ts":
    "compiled-in hosts: the one call every Iranian gateway makes (#157). Each gateway builds the " +
    "URL from its own module constants (a live host, and a sandbox host chosen by a boolean " +
    "setting); no setting and no request names a host.",
  "services/payments/providers/zarinpal.provider.ts":
    "compiled-in host set: sandbox or live, both module constants, chosen by a boolean setting.",
  "services/security/captcha.ts":
    "compiled-in host set: the provider's verify URL is looked up in a module-level map, and an " +
    "unknown provider is refused rather than fetched.",
};

describe("🔴 AC 5 — no raw fetch outside the boundary", () => {
  const files = sourceFiles(SRC);

  /** `fetch(` that is not `safeFetch(` and not a Prisma or DOM method. */
  const RAW_FETCH = /(?<![\w.])fetch\s*\(/;

  it("finds the call sites it is looking for, so the detector is not vacuous", () => {
    // The non-vacuity control. A pattern that matched nothing would pass for
    // the same reason a clean tree does, and the two are indistinguishable
    // without this.
    const found = files.filter((file) =>
      RAW_FETCH.test(withoutComments(readFileSync(file, "utf8"))),
    );
    expect(found.length).toBeGreaterThan(0);
  });

  it("finds none that is not declared, with its reason", () => {
    const offenders = files
      .map((file) => file.slice(SRC.length))
      .filter((relative) => !(relative in RAW_FETCH_EXEMPTIONS))
      .filter((relative) =>
        RAW_FETCH.test(withoutComments(readFileSync(join(SRC, relative), "utf8"))),
      )
      .filter((relative) => !relative.startsWith("lib/http/"));

    expect(
      offenders,
      "these call `fetch` directly. Route them through `safeFetch`, or declare them in " +
        "RAW_FETCH_EXEMPTIONS in this file WITH the reason the host cannot be steered:\n  " +
        offenders.join("\n  "),
    ).toEqual([]);
  });

  it("keeps the exemption list honest — every entry still has a fetch in it", () => {
    // An exemption that outlives its call site is a reason nobody can check,
    // and the next person reads it as a rule.
    const stale = Object.keys(RAW_FETCH_EXEMPTIONS).filter(
      (relative) => !RAW_FETCH.test(withoutComments(readFileSync(join(SRC, relative), "utf8"))),
    );
    expect(stale, `remove these from RAW_FETCH_EXEMPTIONS:\n  ${stale.join("\n  ")}`).toEqual([]);
  });

  it("🔴 lets nothing in src/ narrow the denied ranges", () => {
    // `deniedRanges` is the boundary's own test seam. A production caller
    // passing it would be a caller choosing which private networks it may
    // reach — which is the boundary switched off, one argument at a time.
    const offenders = files
      .map((file) => file.slice(SRC.length))
      .filter((relative) =>
        withoutComments(readFileSync(join(SRC, relative), "utf8")).includes("deniedRanges"),
      )
      .filter((relative) => relative !== "lib/http/safe-fetch.ts");

    expect(offenders, `these narrow the SSRF range table:\n  ${offenders.join("\n  ")}`).toEqual(
      [],
    );
  });
});

describe("the doc comment says what this is (AC 6)", () => {
  it("calls itself an SSRF boundary, so nobody simplifies the resolution away", () => {
    const source = readFileSync(join(SRC, "lib/http/safe-fetch.ts"), "utf8");
    expect(source).toContain("server-side request forgery boundary");
    expect(source).toContain("not a convenience");
  });
});
