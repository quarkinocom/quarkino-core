import { describe, expect, it } from "vitest";
import { visitorStartBucket } from "../../src/services/helpdesk/chat/address-bucket.js";

/** The bucket a visitor-start counter keys an address by (#183 D2). */
describe("visitorStartBucket", () => {
  it("counts an IPv4 address by itself", () => {
    expect(visitorStartBucket("203.0.113.4")).toBe("203.0.113.4");
    expect(visitorStartBucket(" 203.0.113.4 ")).toBe("203.0.113.4");
    expect(visitorStartBucket("203.0.113.5")).not.toBe(visitorStartBucket("203.0.113.4"));
  });

  it("🔒 counts every address of one IPv6 /64 as one bucket", () => {
    const one = visitorStartBucket("2001:db8:1:2::1");
    for (const address of [
      "2001:db8:1:2:aaaa:bbbb:cccc:dddd",
      "2001:0db8:0001:0002:0000:0000:0000:0002",
      "2001:DB8:1:2:FFFF:FFFF:FFFF:FFFF",
      "2001:db8:1:2::",
      "2001:db8:1:2::1%eth0",
      "2001:db8:1:2:0:0:198.51.100.7",
    ]) {
      expect(visitorStartBucket(address), address).toBe(one);
    }
    expect(one).toBe("2001:0db8:0001:0002::/64");
  });

  it("🔒 keeps two /64s apart, however close", () => {
    expect(visitorStartBucket("2001:db8:1:3::1")).not.toBe(visitorStartBucket("2001:db8:1:2::1"));
    expect(visitorStartBucket("::1")).toBe("0000:0000:0000:0000::/64");
    expect(visitorStartBucket("fe80::1")).toBe("fe80:0000:0000:0000::/64");
  });

  it("🔒 counts an IPv4-mapped address as the IPv4 address it carries", () => {
    expect(visitorStartBucket("::ffff:203.0.113.4")).toBe("203.0.113.4");
    expect(visitorStartBucket("::FFFF:cb00:7104")).toBe("203.0.113.4");
    expect(visitorStartBucket("0:0:0:0:0:ffff:203.0.113.4")).toBe("203.0.113.4");
    // Not mapped: another prefix in front of the same tail is IPv6.
    expect(visitorStartBucket("64:ff9b::203.0.113.4")).toBe("0064:ff9b:0000:0000::/64");
  });

  it("keeps what is no address as its own bucket, so it is limited rather than let through", () => {
    expect(visitorStartBucket("unknown")).toBe("unknown");
    expect(visitorStartBucket("2001:db8::1::2")).toBe("2001:db8::1::2");
  });
});
