import { describe, expect, it } from "vitest";

import {
  appendUtmParams,
  bucketFor,
  CAMPAIGN_NONE,
  CAMPAIGN_OVERFLOW,
  MAX_CAMPAIGNS_PER_LINK_DAY,
  normaliseCampaign,
  readUtmParams,
} from "../../src/services/seo/short-link-campaign.js";

/**
 * Campaign attribution on a short link (M65 T65.3, #499).
 *
 * The pure half. Three claims carry the task:
 *
 *   - what is read out of a request is FIVE keys, not a query string (🔒);
 *   - the destination wins a UTM collision (D65.6a);
 *   - the dimension is bounded, and what happens past the bound is declared
 *     rather than silent (AC 8).
 */

describe("normalising a campaign", () => {
  it("reduces to a slug", () => {
    expect(normaliseCampaign("Spring Sale 2026")).toBe("spring-sale-2026");
    expect(normaliseCampaign("  NEWSLETTER  ")).toBe("newsletter");
    expect(normaliseCampaign("summer_2026.v2")).toBe("summer_2026.v2");
  });

  it("counts one campaign once, however it was capitalised", () => {
    // `url-path.ts`'s reasoning for lower-casing a path: the web treats these
    // as distinct and humans do not, and an aggregate should say "this campaign
    // got four hundred clicks" rather than say it three times.
    expect(normaliseCampaign("SpringSale")).toBe(normaliseCampaign("springsale"));
  });

  it("answers the no-campaign bucket for anything that is not one (AC 6)", () => {
    // An ANSWER, not a failure: the click still counts.
    expect(normaliseCampaign(undefined)).toBe(CAMPAIGN_NONE);
    expect(normaliseCampaign("")).toBe(CAMPAIGN_NONE);
    expect(normaliseCampaign("   ")).toBe(CAMPAIGN_NONE);
    expect(normaliseCampaign(42)).toBe(CAMPAIGN_NONE);
    expect(normaliseCampaign("!!!")).toBe(CAMPAIGN_NONE);
  });

  it("truncates rather than rejecting a very long campaign", () => {
    expect(normaliseCampaign("a".repeat(500))).toHaveLength(64);
  });

  it("🔴 can never produce the overflow bucket", () => {
    // The parentheses are why. A value an operator supplies is reduced to the
    // slug charset, so `(other)` means exactly one thing and cannot be confused
    // with a campaign somebody actually named "other".
    expect(normaliseCampaign(CAMPAIGN_OVERFLOW)).toBe("other");
    expect(normaliseCampaign("(other)")).not.toBe(CAMPAIGN_OVERFLOW);
  });
});

describe("🔒 reading a request's campaign parameters", () => {
  it("takes the five utm keys and nothing else", () => {
    const params = readUtmParams({
      utm_source: "newsletter",
      utm_campaign: "spring",
      fbclid: "IwAR0-something-identifying",
      session: "abc",
      "x-forwarded-for": "198.51.100.22",
    });
    // Everything else in the query is not looked at, which is a narrower
    // promise than "we do not store it".
    expect(params).toEqual({ utm_source: "newsletter", utm_campaign: "spring" });
  });

  it("survives a query that is not an object", () => {
    expect(readUtmParams(undefined)).toEqual({});
    expect(readUtmParams(null)).toEqual({});
    expect(readUtmParams("utm_campaign=spring")).toEqual({});
  });

  it("drops an over-long value rather than truncating it", () => {
    // A truncated campaign is a DIFFERENT campaign, silently, and a URL built
    // from one would be wrong in a way nobody could see.
    expect(readUtmParams({ utm_campaign: "x".repeat(500) })).toEqual({});
  });

  it("ignores a repeated parameter, which arrives as an array", () => {
    expect(readUtmParams({ utm_campaign: ["a", "b"] })).toEqual({});
  });
});

describe("D65.6a — appending the campaign to the destination", () => {
  it("appends to an internal path", () => {
    expect(appendUtmParams("/spring", { utm_source: "news", utm_campaign: "sale" })).toBe(
      "/spring?utm_source=news&utm_campaign=sale",
    );
  });

  it("appends to an external URL, keeping what is already there", () => {
    expect(appendUtmParams("https://ok.example/p?ref=x", { utm_campaign: "sale" })).toBe(
      "https://ok.example/p?ref=x&utm_campaign=sale",
    );
  });

  it("🔴 lets the DESTINATION's own value win a collision", () => {
    // Somebody who put a fully-formed UTM URL inside a short link did so
    // deliberately. Overwriting it makes THEIR report wrong rather than ours —
    // which is worse, because we never find out.
    expect(
      appendUtmParams("/spring?utm_campaign=deliberate", { utm_campaign: "from-the-request" }),
    ).toBe("/spring?utm_campaign=deliberate");
  });

  it("fills only the parameters the destination is missing", () => {
    const out = appendUtmParams("/p?utm_source=theirs", {
      utm_source: "ours",
      utm_medium: "email",
    });
    expect(out).toContain("utm_source=theirs");
    expect(out).toContain("utm_medium=email");
    expect(out).not.toContain("ours");
  });

  it("leaves the destination untouched when there is nothing to append", () => {
    expect(appendUtmParams("/plain", {})).toBe("/plain");
  });

  it("encodes rather than injecting", () => {
    expect(appendUtmParams("/p", { utm_campaign: "a&b=c d" })).toBe("/p?utm_campaign=a%26b%3Dc+d");
  });

  it("returns an unparseable destination untouched", () => {
    // The safe failure: a link that still works and is not attributed beats a
    // link that does not work.
    expect(appendUtmParams("not a url", { utm_campaign: "x" })).toBe("not a url");
  });
});

describe("AC 8 — the dimension is bounded, and the bound is declared", () => {
  const many = new Set(Array.from({ length: MAX_CAMPAIGNS_PER_LINK_DAY }, (_, i) => `c-${i}`));

  it("keeps a campaign that is already being counted, however full the day is", () => {
    // The cap closes the door on NEW values, never on ones already counting —
    // or a busy campaign would start landing in the overflow bucket halfway
    // through its own day.
    expect(bucketFor("c-3", many)).toBe("c-3");
  });

  it("sends a new campaign past the cap to the declared bucket, not to nothing", () => {
    // Still counted (AC 6). What is lost is which campaign the clicks belonged
    // to — not the clicks.
    expect(bucketFor("brand-new", many)).toBe(CAMPAIGN_OVERFLOW);
  });

  it("lets a new campaign in while there is room", () => {
    expect(bucketFor("brand-new", new Set(["a", "b"]))).toBe("brand-new");
  });

  it("does not let the two declared buckets consume a slot", () => {
    // Otherwise the cap would shrink by one the moment the overflow bucket was
    // first used, and by another for every link with unattributed traffic —
    // which is nearly all of them.
    const nearlyFull = new Set([
      ...Array.from({ length: MAX_CAMPAIGNS_PER_LINK_DAY - 1 }, (_, i) => `c-${i}`),
      CAMPAIGN_NONE,
      CAMPAIGN_OVERFLOW,
    ]);
    expect(bucketFor("one-more", nearlyFull)).toBe("one-more");
  });

  it("never sends the no-campaign bucket to overflow", () => {
    expect(bucketFor(CAMPAIGN_NONE, many)).toBe(CAMPAIGN_NONE);
  });
});
