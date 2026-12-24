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
 *   MR2. only an ISO instant is touched: a date, a link, a code and a name are not.
 *   MR3. 🔴 the greeting names a person who has a name and is neutral for one
 *        who has none; a template written with `firstName` still gets a word.
 *   MR4. 🔴 the name the installer gave an account is nobody's name.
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
      day: "2026-12-24",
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
