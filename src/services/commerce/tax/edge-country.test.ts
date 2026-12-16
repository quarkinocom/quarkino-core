import { describe, expect, it } from "vitest";
import { readEdgeCountry } from "./edge-country.js";

describe("readEdgeCountry", () => {
  it("reads a two-letter country, whatever its case", () => {
    expect(readEdgeCountry("fr")).toBe("FR");
    expect(readEdgeCountry(" IT ")).toBe("IT");
    expect(readEdgeCountry(["DE", "FR"])).toBe("DE");
  });

  it("is no evidence for an address the edge could not place, or a value that is no country", () => {
    // `XX` is the edge's "unknown"; `T1` is Cloudflare's word for Tor.
    for (const value of ["XX", "xx", "T1", "", "FRA", "F", undefined]) {
      expect(readEdgeCountry(value), String(value)).toBeNull();
    }
  });
});
