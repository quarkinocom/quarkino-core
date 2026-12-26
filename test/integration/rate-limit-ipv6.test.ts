import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

/**
 * #310: a per-address limit counts an IPv6 client by its /64, through the real
 * limiter. One person holds the whole prefix, so counted by the full address
 * each new one was a fresh budget.
 */
const { buildApp } = await import("../../src/app.js");
const { rateLimitAddress } = await import("../../src/services/security/rate-limit-address.js");

let app: FastifyInstance | undefined;
beforeEach(async () => {
  // A new app each time: its limiter's counters are its own.
  await app?.close();
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app?.close());

/** Every address of `from(n)` in turn, until one is refused: how many were let through. */
async function letThrough(
  route: { url: string; payload?: object },
  from: (n: number) => string,
  tries: number,
): Promise<number> {
  for (let n = 0; n < tries; n += 1) {
    const res = await app!.inject({
      method: "POST",
      url: route.url,
      remoteAddress: from(n),
      ...(route.payload ? { payload: route.payload } : {}),
    });
    if (res.statusCode === 429) return n;
  }
  return tries;
}

const REFRESH = { url: "/auth/refresh" };
const LOOKUP = {
  url: "/orders/lookup",
  payload: { orderNumber: "NONE-1", email: "nobody@example.com" },
};

describe.each([
  // The plugin's own key (`keyGeneratorFor`), and a route that writes one of its own.
  { name: "a tiered route", route: REFRESH, limit: 60 },
  { name: "the shared budget of the order lookups", route: LOOKUP, limit: 10 },
])("$name", ({ route, limit }) => {
  it("🔴 gives the addresses of one /64 one budget, and another /64 its own", async () => {
    const inside = (n: number) => `2001:db8:1:2:${(n + 1).toString(16)}::${n + 1}`;
    expect(await letThrough(route, inside, limit + 5)).toBe(limit);
    expect(await letThrough(route, () => "2001:db8:1:3::1", 1)).toBe(1);
  });

  it("🔴 counts an IPv4-mapped address as the IPv4 address it carries", async () => {
    const spelt = (n: number) => ["203.0.113.4", "::ffff:203.0.113.4", "::ffff:cb00:7104"][n % 3]!;
    expect(await letThrough(route, spelt, limit + 5)).toBe(limit);
    // Every mapped address is in one /64: they must not share a budget for it.
    expect(await letThrough(route, () => "::ffff:203.0.113.5", 1)).toBe(1);
  });
});

it("🔴 the two order lookups share one budget across a /64, not one each", async () => {
  // Ten on one door, each from another address, and the other door is spent too:
  // only the budget the two routes share can refuse here.
  const inside = (n: number) => `2001:db8:1:2::${(n + 1).toString(16)}`;
  expect(await letThrough(LOOKUP, inside, 10)).toBe(10);
  const phone = {
    url: "/orders/lookup/phone",
    payload: { orderNumber: "NONE-1", phone: "+989120000000" },
  };
  expect(await letThrough(phone, () => inside(77), 1)).toBe(0);
});

describe("rateLimitAddress", () => {
  it.each([
    ["198.51.100.7", "198.51.100.7"],
    ["::ffff:198.51.100.7", "198.51.100.7"],
    ["::FFFF:C633:6407", "198.51.100.7"],
    ["2001:DB8::1", "2001:0db8:0000:0000::/64"],
    ["2001:db8:0:0:ffff::2", "2001:0db8:0000:0000::/64"],
    ["fe80::1%eth0", "fe80:0000:0000:0000::/64"],
    ["  not an address ", "not an address"],
    ["", ""],
  ])("%j is counted as %j", (given, counted) => {
    expect(rateLimitAddress(given)).toBe(counted);
  });

  it("🔴 no limiter key is made from the raw address", () => {
    const raw: string[] = [];
    for (const dir of ["routes", "plugins", "services", "controllers", "modules"]) {
      const root = join(import.meta.dirname, "../../src", dir);
      for (const file of readdirSync(root, { recursive: true, encoding: "utf8" })) {
        if (!file.endsWith(".ts")) continue;
        const text = readFileSync(join(root, file), "utf8");
        // The two forms a key took: `ip:${request.ip}` and `account ?? request.ip`.
        if (/ip:\$\{request\.ip\}|\?\? request\.ip\b/.test(text)) raw.push(`${dir}/${file}`);
      }
    }
    expect(raw, "key it by rateLimitAddress(request.ip)").toEqual([]);
  });
});
