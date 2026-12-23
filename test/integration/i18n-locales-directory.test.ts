import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { bustLocaleConfig } = await import("../../src/services/i18n/locale-settings.js");
const { firstPartyI18n } = await import("../helpers/composition.js");
// What the core ships: the first-party units' catalogues (M76 D76.4).
const { catalogues: FIRST_PARTY_CATALOGUES, messages: firstPartyMessages } = await firstPartyI18n();
const { localeDirection } = await import("../../src/i18n/locales.js");
const { runInComposition } = await import("../../src/modules/composed.js");
const { composeUnits } = await import("../../src/modules/composition.js");
const { composeSelection, unitsWithLocalesDirectory } =
  await import("../../src/modules/locales-unit.js");
const { readLocalesDirectory } = await import("../../src/i18n/locales-directory.js");
const { selectModules } = await import("../../src/modules/selection.js");
const { settingSpecs } = await import("../../src/services/settings/setting-specs.js");
const { checkLocales } = await import("../../scripts/i18n/check-locales.js");
const { describeParityGaps } = await import("../../src/i18n/catalogue.js");
const { sourceFiles, readSource } = await import("../endpoint/_meta/org-scope-predicates.js");

/**
 * A language an operator adds with files and configuration, and no code (M72
 * T72.6): `QUARKINO_LOCALES_DIR`, here `test/fixtures/locales`, which holds a
 * German `locale.json` and a catalogue for the kernel and for each module.
 *
 * The fixture is a real, partial translation: a few messages per unit, the ones
 * the requests below provoke. Everything it leaves out answers in English, and
 * the parity check says which.
 */

const FIXTURE = join(import.meta.dirname, "../fixtures/locales");
const everything = selectModules("all");
const scratch: string[] = [];

/** A copy of the fixture, changed, in a directory of its own. */
function directory(change: (root: string) => void = () => {}): string {
  const root = mkdtempSync(join(tmpdir(), "quarkino-locales-"));
  scratch.push(root);
  cpSync(FIXTURE, root, { recursive: true });
  change(root);
  return root;
}

const write = (root: string, path: string, body: unknown) => {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), typeof body === "string" ? body : JSON.stringify(body));
};

afterAll(() => {
  for (const root of scratch) rmSync(root, { recursive: true, force: true });
});

async function enable(...codes: string[]): Promise<void> {
  // A locale is only negotiable once the instance has ENABLED it: a known one
  // that is not would be answered in the default.
  await prisma.setting.create({
    data: {
      key: "i18n_active_locales",
      group: "locales",
      label: "Active locales",
      type: "TEXT",
      value: JSON.stringify(codes),
    },
  });
  await bustLocaleConfig();
}

describe("German from a directory, with no change under src/ (AC2)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp({ localesDir: FIXTURE });
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase();
    await enable("en", "fa", "de");
  });

  const cases = [
    // [unit, request, the German it answers with]
    [
      "kernel",
      { method: "POST", url: "/auth/otp/request", payload: {} },
      "Die Anfrage ist ungültig. Bitte prüfen Sie die markierten Felder.",
    ],
    [
      "content",
      { method: "GET", url: "/content/no-such-type/no-such-entry" },
      "Inhalt nicht gefunden.",
    ],
    ["content", { method: "GET", url: "/menus/no-such-menu" }, "Menü nicht gefunden."],
    ["engagement", { method: "GET", url: "/forms/no-such-form" }, "Formular nicht gefunden."],
    ["commerce", { method: "POST", url: "/cart/reserve", payload: {} }, "Ihr Warenkorb ist leer."],
    ["commerce", { method: "DELETE", url: "/cart/coupon/NOPE" }, "Gutschein nicht gefunden."],
    [
      "commerce",
      { method: "POST", url: "/orders/lookup", payload: { orderNumber: "X-1", email: "a@b.co" } },
      "Bestellung nicht gefunden.",
    ],
  ] as const;

  it.each(cases)("%s answers ?locale=de in German: %j", async (_unit, request, german) => {
    const res = await app.inject({ ...request, url: `${request.url}?locale=de` });
    expect(res.json().error.message).toBe(german);
    expect(res.headers["content-language"]).toBe("de");
    // The same request in Persian is untouched by the directory.
    const fa = await app.inject({ ...request, url: `${request.url}?locale=fa` });
    expect(fa.headers["content-language"]).toBe("fa");
    expect(fa.json().error.message).not.toBe(german);
  });

  it("a field's message is German too, and Accept-Language reaches it", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/auth/otp/request",
      headers: { "accept-language": "de-DE,de;q=0.9,en;q=0.5" },
      payload: {},
    });
    expect(res.headers["content-language"]).toBe("de");
    expect(res.json().error.details.fields.email).toBe("Dieses Feld ist erforderlich.");
  });

  it("nothing under src/ carries a word of the German", () => {
    const german = ["kernel", "content", "engagement", "commerce"].flatMap((unit) =>
      Object.values(
        JSON.parse(readFileSync(join(FIXTURE, "de", `${unit}.json`), "utf8")) as Record<
          string,
          string
        >,
      ),
    );
    expect(german.length).toBeGreaterThan(8);
    const carriers = sourceFiles().filter((file) => {
      const source = readSource(file);
      return source.includes("Deutsch") || german.some((text) => source.includes(text));
    });
    expect(carriers).toEqual([]);
  });

  it("a default-locale setting offers the directory's language (the sync converges it)", () => {
    // Read inside a composition each time: this process's own is the app's
    // above, directory and all.
    const options = (composition: ReturnType<typeof composeUnits>) =>
      runInComposition(
        composition,
        () => settingSpecs().find((spec) => spec.key === "i18n_default_locale")!.config!.options,
      );
    expect(options(composeUnits(everything.units))).toEqual([
      { value: "en", label: "English" },
      { value: "fa", label: "Persian" },
    ]);
    expect(options(composeUnits(unitsWithLocalesDirectory(everything, FIXTURE)))).toEqual([
      { value: "en", label: "English" },
      { value: "fa", label: "Persian" },
      { value: "de", label: "German" },
    ]);
  });
});

describe("parity names the module, the locale and the key (AC3)", () => {
  /** German commerce, complete but for one message. */
  const almost = () =>
    directory((root) => {
      const english = FIRST_PARTY_CATALOGUES.find(
        (catalogue) => catalogue.unit === "commerce" && catalogue.locale === "en",
      )!.messages;
      write(
        root,
        "de/commerce.json",
        Object.fromEntries(
          Object.entries(english)
            .filter(([key]) => key !== "cart.empty")
            .map(([key, message]) => [key, `[de] ${message}`]),
        ),
      );
    });

  it("npm run locales:check fails naming commerce, de and cart.empty", () => {
    const { gaps, locales } = checkLocales(almost(), everything);
    expect(locales).toEqual(["en", "fa", "de"]);
    const commerce = gaps.filter((gap) => gap.unit === "commerce");
    expect(commerce).toEqual([
      { unit: "commerce", locale: "de", missing: ["cart.empty"], extra: [] },
    ]);
    expect(describeParityGaps(commerce)).toEqual(["de/commerce: 1 missing (cart.empty)"]);
  });

  it("a key the baseline does not have is named too: a typo translates nothing", () => {
    const root = directory((dir) =>
      write(dir, "de/engagement.json", {
        "form.form_not_found": "Formular nicht gefunden.",
        "form.form_not_fuond": "Formular nicht gefunden.",
      }),
    );
    const engagement = checkLocales(root, everything).gaps.find(
      (gap) => gap.unit === "engagement",
    )!;
    expect(engagement.extra).toEqual(["form.form_not_fuond"]);
  });

  it("and the running app answers the missing one in English", async () => {
    const app = await buildApp({ localesDir: almost() });
    try {
      await app.ready();
      await resetDatabase();
      await enable("en", "de");
      const missing = await app.inject({
        method: "POST",
        url: "/cart/reserve?locale=de",
        payload: {},
      });
      expect(missing.json().error.message).toBe(firstPartyMessages("en")["cart.empty"]);
      const present = await app.inject({
        method: "POST",
        url: "/orders/lookup?locale=de",
        payload: { orderNumber: "X-1", email: "a@b.co" },
      });
      expect(present.json().error.message).toBe(
        `[de] ${firstPartyMessages("en")["order.not_found"]}`,
      );
    } finally {
      await app.close();
    }
    // It builds a whole app: 10.5 s of the 15 s default beside a full local run. It gets 60 s.
  }, 60_000);
});

describe("a disabled module's catalogue in the directory is not loaded (AC4)", () => {
  const withoutCommerce = selectModules(["content", "engagement"]);

  it("its file is skipped, and none of its words is composed", () => {
    const read = readLocalesDirectory(FIXTURE, {
      known: [...withoutCommerce.units, ...withoutCommerce.disabled].map((u) => u.id),
      enabled: withoutCommerce.units.map((u) => u.id),
    });
    expect(read.skipped).toEqual(["de/commerce.json"]);
    expect(read.messages.map((c) => c.unit)).toEqual(["content", "engagement", "kernel"]);
    const composition = composeUnits(unitsWithLocalesDirectory(withoutCommerce, FIXTURE));
    const german = composition
      .slot<{ unit: string; locale: string }>("messages")
      .entries.filter((c) => c.locale === "de")
      .map((c) => c.unit);
    expect(german.sort()).toEqual(["content", "engagement", "kernel"]);
    expect(checkLocales(FIXTURE, withoutCommerce).skipped).toEqual(["de/commerce.json"]);
  });

  it("is known where it is served: the directory's languages are among every unit's (D76.4)", () => {
    const composition = composeSelection(withoutCommerce, FIXTURE);
    const locales = (of: typeof composition) =>
      of.slot<{ code: string }>("locales").entries.map((locale) => locale.code);
    expect(locales(composition.known!)).toEqual(locales(composition));
    expect(locales(composition)).toContain("de");
    const commerce = composition
      .known!.slot<{ unit: string }>("messages")
      .entries.filter((catalogue) => catalogue.unit === "commerce");
    expect(commerce.length).toBeGreaterThan(0);
  });
});

describe("an entry the directory cannot load fails the boot, naming it (AC5)", () => {
  const refusal = (change: (root: string) => void) => {
    const root = directory(change);
    return () => composeUnits(unitsWithLocalesDirectory(everything, root));
  };

  it("a folder whose name is not a locale code", () => {
    expect(
      refusal((root) => cpSync(join(root, "de"), join(root, "DE_de"), { recursive: true })),
    ).toThrow(
      /QUARKINO_LOCALES_DIR holds what it cannot load:\n {2}\S+\/DE_de: "DE_de" is not a locale code/,
    );
  });

  it("a direction that is not ltr or rtl, naming the file", () => {
    expect(
      refusal((root) =>
        write(root, "de/locale.json", { name: "German", nativeName: "Deutsch", direction: "up" }),
      ),
    ).toThrow(/\/de\/locale\.json: Locale "de" has the direction "up"; it is "ltr" or "rtl"/);
  });

  it("a locale.json whose code is not its folder's, or that lacks a name", () => {
    expect(
      refusal((root) =>
        write(root, "de/locale.json", {
          code: "at",
          name: "German",
          nativeName: "Deutsch",
          direction: "ltr",
        }),
      ),
    ).toThrow(/de\/locale\.json names the code "at", but its folder is "de"/);
    expect(
      refusal((root) => write(root, "de/locale.json", { nativeName: "Deutsch", direction: "ltr" })),
    ).toThrow(/de\/locale\.json: Locale "de" needs a name/);
  });

  it("a catalogue for a unit the core does not have, a file that is not JSON, and a stray file", () => {
    expect(refusal((root) => write(root, "de/billing.json", {}))).toThrow(
      /de\/billing\.json is for "billing", which is not a unit this core has \(kernel, content, wallet, payments, commerce, engagement, chat_bots, helpdesk\)/,
    );
    expect(refusal((root) => write(root, "de/kernel.json", "{ not json"))).toThrow(
      /de\/kernel\.json is not valid JSON/,
    );
    expect(refusal((root) => write(root, "de/notes.txt", "hello"))).toThrow(
      /de\/notes\.txt is not a JSON file/,
    );
    expect(refusal((root) => write(root, "de.json", {}))).toThrow(
      /de\.json is a file; each entry is a folder named by its locale code/,
    );
  });

  it("every problem at once, so one fix run is enough", () => {
    const fails = refusal((root) => {
      write(root, "de/billing.json", {});
      write(root, "de/notes.txt", "hello");
    });
    expect(fails).toThrow(/billing\.json[\s\S]*notes\.txt/);
  });

  it("a language nobody declares, a language the kernel already brings, a key in a borrowed namespace", () => {
    expect(refusal((root) => write(root, "xx/kernel.json", { "user.not_found": "x" }))).toThrow(
      /"QUARKINO_LOCALES_DIR" contributes "kernel\/xx" to messages, which its registry refuses: it is in "xx", which no unit composed here brings/,
    );
    expect(
      refusal((root) =>
        write(root, "fa/locale.json", { name: "Persian", nativeName: "فارسی", direction: "rtl" }),
      ),
    ).toThrow(/"fa" is contributed to locales twice: by "kernel" and by "QUARKINO_LOCALES_DIR"/);
    expect(
      refusal((root) => write(root, "de/commerce.json", { "user.not_found": "Kein Benutzer." })),
    ).toThrow(/The message namespace "user" is used by "kernel" and by "commerce"/);
  });

  it("a directory that is not there", () => {
    expect(() =>
      composeUnits(unitsWithLocalesDirectory(everything, join(FIXTURE, "missing"))),
    ).toThrow(/QUARKINO_LOCALES_DIR is "\S+missing", which is not a directory this can read/);
  });

  it("and the app does not build", async () => {
    const root = directory((dir) => write(dir, "de/billing.json", {}));
    await expect(buildApp({ localesDir: root })).rejects.toThrow(
      /de\/billing\.json is for "billing"/,
    );
  });

  it("a right-to-left language from the directory is right-to-left everywhere it is read", () => {
    const root = directory((dir) =>
      write(dir, "ckb/locale.json", {
        name: "Central Kurdish",
        nativeName: "کوردی",
        direction: "rtl",
      }),
    );
    const composition = composeUnits(unitsWithLocalesDirectory(everything, root));
    expect(runInComposition(composition, () => localeDirection("ckb"))).toBe("rtl");
    // A language with no catalogue of its own yet: every unit's messages are missing.
    const gaps = checkLocales(root, everything).gaps.filter((gap) => gap.locale === "ckb");
    expect(gaps.map((gap) => gap.unit).sort()).toEqual([
      // M81 T81.16: `everything` names the opt-in modules too (chat_bots, helpdesk).
      "chat_bots",
      "commerce",
      "content",
      "engagement",
      // Not the helpdesk: its catalogue has no key yet, so nothing is missing (#182).
      "kernel",
      "payments",
      "wallet",
    ]);
  });
});
