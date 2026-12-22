import { describe, expect, it } from "vitest";
import {
  escapeXml,
  soapEnvelope,
  soapValue,
} from "../../src/services/payments/providers/iran/soap.js";
import { tehranTime } from "../../src/services/payments/providers/iran/tehran-time.js";

/** The SOAP the bank gateways speak, and the bank's clock (#157). */
describe("the Iranian gateways' SOAP", () => {
  it("escapes every value, so a password cannot add an element", () => {
    expect(escapeXml(`a&b<c>"d'`)).toBe("a&amp;b&lt;c&gt;&quot;d&apos;");
    const xml = soapEnvelope({
      namespace: "http://x/",
      operation: "op",
      soapAction: "",
      qualified: false,
      params: [["userPassword", "</userPassword><evil>1</evil>"]],
    });
    expect(xml).not.toContain("<evil>");
    expect(soapValue(xml, "userPassword")).toBe("</userPassword><evil>1</evil>");
  });

  it("keeps the children in the order given, qualified or not, inside a wrapper", () => {
    const xml = soapEnvelope({
      namespace: "https://ns/",
      operation: "Sale",
      soapAction: "",
      qualified: true,
      wrapper: "requestData",
      params: [
        ["LoginAccount", "pin"],
        ["Amount", 1000],
      ],
    });
    expect(xml).toContain(
      "<ns:Sale><ns:requestData><ns:LoginAccount>pin</ns:LoginAccount><ns:Amount>1000</ns:Amount></ns:requestData></ns:Sale>",
    );
  });

  it("reads an element whatever its prefix, with entities, empty or missing", () => {
    const xml =
      `<s:Envelope xmlns:s="x"><s:Body><r xmlns="y"><a:Token>9007199254740993123</a:Token>` +
      `<Message>A &amp; B &#1587;</Message><Empty/><Status attr="1">0</Status></r></s:Body></s:Envelope>`;
    expect(soapValue(xml, "Token")).toBe("9007199254740993123");
    expect(soapValue(xml, "Message")).toBe("A & B \u0633");
    expect(soapValue(xml, "Empty")).toBe("");
    expect(soapValue(xml, "Status")).toBe("0");
    expect(soapValue(xml, "RRN")).toBeNull();
  });

  it("a tag that is a prefix of another is not mistaken for it", () => {
    expect(soapValue("<TokenId>1</TokenId><Token>2</Token>", "Token")).toBe("2");
  });

  it("tells the time in Tehran, whatever the server's zone", () => {
    expect(tehranTime(new Date("2026-12-22T20:45:07Z"))).toEqual({
      year: "2026",
      month: "12",
      day: "23",
      hour: "00",
      minute: "15",
      second: "07",
    });
  });
});
