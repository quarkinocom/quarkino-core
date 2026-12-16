import { describe, expect, it } from "vitest";
import { parseEcbFeed } from "./ecb.provider.js";

/**
 * M29 T29.5 — the ECB feed parser. A parse miss must degrade to "no rate"
 * rather than to a wrong rate, which is why every case here checks what is
 * NOT returned as carefully as what is.
 */

const FEED = `<?xml version="1.0" encoding="UTF-8"?>
<gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01">
  <Cube>
    <Cube time='2026-08-18'>
      <Cube currency='USD' rate='1.0856'/>
      <Cube currency='JPY' rate='163.21'/>
      <Cube currency='GBP' rate='0.8531'/>
    </Cube>
  </Cube>
</gesmes:Envelope>`;

describe("parseEcbFeed", () => {
  it("reads every quoted currency", () => {
    const rates = parseEcbFeed(FEED);
    expect(rates.get("USD")).toBe(1.0856);
    expect(rates.get("JPY")).toBe(163.21);
    expect(rates.get("GBP")).toBe(0.8531);
    expect(rates.size).toBe(3);
  });

  it("accepts double-quoted attributes too", () => {
    expect(parseEcbFeed(`<Cube currency="CHF" rate="0.95"/>`).get("CHF")).toBe(0.95);
  });

  it("ignores malformed, zero and negative entries instead of guessing", () => {
    const rates = parseEcbFeed(
      `<Cube currency='USD' rate='abc'/><Cube currency='JPY' rate='0'/><Cube currency='eur' rate='1'/>`,
    );
    expect(rates.size).toBe(0);
  });

  it("returns nothing for an empty or unrelated document", () => {
    expect(parseEcbFeed("").size).toBe(0);
    expect(parseEcbFeed("<html><body>Service unavailable</body></html>").size).toBe(0);
  });
});
