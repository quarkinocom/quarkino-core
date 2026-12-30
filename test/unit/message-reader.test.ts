import { describe, expect, it } from "vitest";
import { contextForReader } from "../../src/services/notifications/render/reader.js";
import {
  addresseeOf,
  firstNameOf,
  INSTALL_ACCOUNT_NAMES,
} from "../../src/services/user/addressee.js";
import { composeFirstParty } from "../helpers/composition.js";

// The message catalogue is the modules' (M76 D76.4): this file reads it with no app.
await composeFirstParty();

/**
 * A message's variables as its reader reads them (#214).
 *
 *   MR1. 🔴 an instant is written in the copy's language, in the zone given,
 *        with the zone named, and in the calendar given: never one derived from
 *        the language.
 *   MR2. a link, a code, a name and a figure in no listed currency are not touched.
 *   MR3. 🔴 the greeting names a person who has a name and is neutral for one
 *        who has none; a template written with `firstName` still gets a word.
 *   MR4. 🔴 the name the installer gave an account is nobody's name.
 *   MR5. 🔴 a day, an amount and a fact with no value are written in the copy's
 *        language too.
 */

const at = "2026-12-24T12:14:48.169Z";
const tehran = { timeZone: "Asia/Tehran", calendar: "gregory" } as const;
const read = (
  context: Record<string, unknown>,
  locale = "en",
  format: Parameters<typeof contextForReader>[2] = tehran,
) => contextForReader(context, locale, format);

describe("MR1 — an instant", () => {
  it("🔴 is written in the language, the zone and the calendar", () => {
    const english = read({ at }).at!;
    expect(english).toMatch(/December 24, 2026/);
    // 12:14 UTC is 15:44 in Tehran, and the reader is told which clock it is.
    expect(english).toMatch(/03:44\sPM GMT\+3:30/);
    expect(read({ at }, "fa").at).toMatch(/۲۴ دسامبر ۲۰۲۶/);
    expect(read({ at }, "fa", { ...tehran, calendar: "persian" }).at).toMatch(/۳ دی ۱۴۰۵/);
    expect(read({ at }, "en", { timeZone: "UTC", calendar: "gregory" }).at).toMatch(/UTC$/);
  });
});

describe("MR2 — what is not an instant", () => {
  it("is left as it was given", () => {
    const context = {
      code: "482913",
      url: `https://x.test/${at}`,
      total: "150,000 IRR",
      odd: "2026-13-45T99:99:99.999Z",
    };
    expect(read(context)).toMatchObject(context);
  });
});

describe("MR3 — the greeting", () => {
  it("🔴 names a person, and is neutral for nobody in particular", () => {
    expect(read({ firstName: "Ada" }).greeting).toBe("Dear Ada,");
    expect(read({ firstName: "سارا" }, "fa").greeting).toBe("سارا عزیز،");
    for (const firstName of ["", "  "]) {
      expect(read({ firstName })).toMatchObject({ greeting: "Hello,", firstName: "there" });
      expect(read({ firstName }, "fa")).toMatchObject({ greeting: "سلام،", firstName: "کاربر" });
    }
    // An event that carries no name at all is not given one.
    expect(read({ at })).not.toHaveProperty("firstName");
  });
});

describe("MR4 — the account's name", () => {
  it("🔴 an install's own account names are no name; a real one is", () => {
    for (const name of Object.values(INSTALL_ACCOUNT_NAMES)) expect(firstNameOf(name)).toBe("");
    expect(firstNameOf({ firstName: " Ada ", lastName: null })).toBe("Ada");
    expect(firstNameOf({ firstName: "Instance", lastName: "Karimi" })).toBe("Instance");
    expect(firstNameOf({ firstName: null, lastName: null })).toBe("");
  });

  it("an operator's panel language comes before their site language", () => {
    const account = { firstName: "Ada", lastName: null, locale: "en" };
    expect(addresseeOf({ ...account, panelLocale: "fa" }).locale).toBe("fa");
    expect(addresseeOf({ ...account, panelLocale: null }).locale).toBe("en");
  });
});

describe("MR5 — a day, an amount, and what a fact is called", () => {
  const TOMAN = { code: "IRT", minorUnit: 0, symbol: "تومان", symbolPosition: "AFTER" } as const;
  const EURO = { code: "EUR", minorUnit: 2, symbol: "€", symbolPosition: "BEFORE" } as const;
  const shop = { ...tehran, calendar: "persian", currencies: [TOMAN, EURO] } as const;

  it("🔴 a day is the same day in every zone, in the calendar and the digits of the copy", () => {
    const west = { timeZone: "America/New_York", calendar: "gregory" } as const;
    expect(read({ due: "2026-12-24" }, "en", west).due).toBe("December 24, 2026");
    expect(read({ due: "2026-12-24" }, "fa", shop).due).toBe("۳ دی ۱۴۰۵");
    expect(read({ due: "2026-13-45" }).due).toBe("2026-13-45");
  });

  it("🔴 an amount has its currency's symbol on its own side, in the copy's digits", () => {
    const amounts = { a: "IRT 840000", b: "EUR 12.50", c: "XAU 3", d: "BMW 320" };
    expect(read(amounts, "fa", shop)).toMatchObject({
      a: "۸۴۰٬۰۰۰ تومان",
      c: "XAU 3",
      d: "BMW 320",
    });
    expect(read(amounts, "en", shop)).toMatchObject({ a: "840,000 تومان", b: "€12.50" });
    // A narrow space would turn the whole text into the costlier alphabet.
    expect(read({ a: "IRT 840000" }, "fr", shop).a).toBe("840 000 تومان");
  });

  it("🔴 a fact with no value, and one the producer names, are words of the copy's language", () => {
    const facts = { courier: "", trackingCode: "", estimatedDelivery: "", refundNote: "refunded" };
    expect(read(facts, "fa")).toMatchObject({
      courier: "پیک",
      trackingCode: "ثبت نشده",
      estimatedDelivery: "ثبت نشده",
      refundNote: "مبلغ پرداختی شما کامل بازگردانده شد.",
    });
    expect(read(facts)).toMatchObject({ courier: "the courier", trackingCode: "not given" });
    expect(read({ courier: "Tipax", refundNote: "" }, "fa")).toMatchObject({
      courier: "Tipax",
      refundNote: "",
    });
  });
});
