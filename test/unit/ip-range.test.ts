import { describe, expect, it } from "vitest";

import { ipv6ToBigInt, isAddressAllowed } from "../../src/lib/http/ip-range.js";

/**
 * Which addresses this process may connect to (M65 T65.5, #503).
 *
 * The range table, driven by a corpus rather than through a socket. This is the
 * half of the SSRF boundary where a mistake is invisible: a table missing one
 * range still refuses everything a casual test tries, and lets exactly the
 * address the attacker wanted through.
 */

describe("🔒 addresses this process may never reach", () => {
  it.each([
    ["127.0.0.1", "loopback"],
    ["127.1.2.3", "the rest of 127/8, which is also loopback"],
    ["0.0.0.0", "this network"],
    ["10.1.2.3", "private"],
    ["172.16.0.1", "private"],
    ["172.31.255.254", "the top of 172.16/12 — the boundary people get wrong"],
    ["192.168.1.1", "private"],
    ["100.64.0.1", "carrier-grade NAT"],
    ["169.254.1.1", "link-local"],
    ["169.254.169.254", "🔴 the cloud metadata service"],
    ["100.100.100.200", "Alibaba's metadata service, inside CGNAT"],
    ["192.0.0.1", "IETF protocol assignments"],
    ["198.18.0.1", "benchmarking"],
    ["224.0.0.1", "multicast"],
    ["255.255.255.255", "broadcast"],
  ])("refuses %s — %s", (address) => {
    expect(isAddressAllowed(address).allowed).toBe(false);
  });

  it.each([
    ["::1", "IPv6 loopback"],
    ["::", "unspecified"],
    ["fd00::1", "unique local"],
    ["fc00::1", "the bottom of fc00::/7"],
    ["fe80::1", "link-local"],
    ["ff02::1", "multicast"],
    ["64:ff9b::a00:1", "NAT64 carrying a private IPv4 address"],
  ])("refuses %s — %s", (address) => {
    expect(isAddressAllowed(address).allowed).toBe(false);
  });

  it.each([
    ["::ffff:127.0.0.1", "loopback, spelled as IPv6"],
    ["::ffff:169.254.169.254", "🔴 the metadata service, spelled as IPv6"],
    ["::ffff:10.0.0.1", "a private address, spelled as IPv6"],
  ])("refuses %s — %s", (address) => {
    // 🔴 The classic bypass. A dual-stack resolver hands back the mapped form,
    // and a table that only knows about colons waves it through — while the
    // socket connects to exactly the IPv4 address that was supposed to be
    // refused.
    expect(isAddressAllowed(address).allowed).toBe(false);
  });

  it("names WHY, so the operator's report can tell a policy refusal from a dead link", () => {
    expect(isAddressAllowed("169.254.169.254").reason).toBe("outbound.address_metadata");
    expect(isAddressAllowed("127.0.0.1").reason).toBe("outbound.address_loopback");
    expect(isAddressAllowed("10.0.0.1").reason).toBe("outbound.address_private");
    expect(isAddressAllowed("fe80::1").reason).toBe("outbound.address_link_local");
  });

  it("refuses an address it cannot parse rather than allowing it", () => {
    // Failing closed costs a request that would probably have failed anyway.
    // Failing open costs whatever is listening on the address nobody could read.
    for (const nonsense of ["", "not-an-address", "999.1.1.1", "1.2.3", "::gggg", "1.2.3.4.5"]) {
      expect(isAddressAllowed(nonsense).allowed, nonsense).toBe(false);
    }
  });
});

describe("addresses on the public internet", () => {
  it.each([
    "8.8.8.8",
    "1.1.1.1",
    "93.184.216.34",
    "172.32.0.1",
    "172.15.255.255",
    "169.253.255.255",
    "169.255.0.0",
    "100.63.255.255",
    "100.128.0.0",
    "2606:4700:4700::1111",
    "2001:4860:4860::8888",
  ])("allows %s", (address) => {
    // The four just outside the private blocks are the ones that matter: an
    // off-by-one in a range table is a table that refuses the public internet
    // or admits the private network, and both are silent.
    expect(isAddressAllowed(address).allowed).toBe(true);
  });
});

describe("parsing IPv6", () => {
  it("expands the compressed form", () => {
    expect(ipv6ToBigInt("::1")).toBe(1n);
    expect(ipv6ToBigInt("0:0:0:0:0:0:0:1")).toBe(1n);
    expect(ipv6ToBigInt("::")).toBe(0n);
  });

  it("expands the IPv4-mapped tail", () => {
    expect(ipv6ToBigInt("::ffff:127.0.0.1")).toBe(ipv6ToBigInt("::ffff:7f00:1"));
  });

  it("drops a zone index, which names an interface rather than an address", () => {
    expect(ipv6ToBigInt("fe80::1%eth0")).toBe(ipv6ToBigInt("fe80::1"));
  });

  it("refuses what is not an address", () => {
    for (const nonsense of ["1::2::3", "::12345", "hello", "1:2:3:4:5:6:7"]) {
      expect(ipv6ToBigInt(nonsense), nonsense).toBeNull();
    }
  });
});
