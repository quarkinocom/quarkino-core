import { describe, expect, it } from "vitest";
import { defineKernel, defineModule } from "../../src/modules/define.js";
import { buildModuleRegistry } from "../../src/modules/registry.js";
import { MODULES } from "../../src/modules/index.js";
import {
  logModuleSelection,
  resolveModuleSelection,
  selectModules,
} from "../../src/modules/selection.js";

/** `QUARKINO_MODULES` and `buildApp({ modules })`, resolved (M70 T70.3). */

const ids = (raw: string | undefined) => resolveModuleSelection(raw).ids;

describe("resolveModuleSelection", () => {
  it("is every first-party module that is not opt-in when the variable is unset (AC1)", () => {
    expect(ids(undefined)).toEqual(["content", "wallet", "payments", "commerce", "engagement"]);
    expect(resolveModuleSelection(undefined).implied).toEqual([]);
    // M81 T81.16: an opt-in module is one an instance names. Unset is what it
    // was before the first of them existed.
    expect(resolveModuleSelection(undefined).modules).toEqual(
      MODULES.modules.filter((module) => !module.optIn),
    );
    expect(MODULES.modules.filter((module) => module.optIn).map((module) => module.id)).toEqual([
      "chat_bots",
      "helpdesk",
    ]);
    expect(ids("wallet,payments,chat_bots")).toEqual(["wallet", "payments", "chat_bots"]);
  });

  it("is exactly what it names, the kernel implicit (AC2)", () => {
    expect(ids("content,wallet,payments,commerce")).toEqual([
      "content",
      "wallet",
      "payments",
      "commerce",
    ]);
    expect(ids("content")).toEqual(["content"]);
    expect(ids("wallet")).toEqual(["wallet"]);
    // M81 T81.7: taking a payment needs no shop.
    expect(ids("wallet,payments")).toEqual(["wallet", "payments"]);
  });

  it("orders by dependency, not by how it was written", () => {
    expect(ids("engagement,commerce,payments,wallet,content")).toEqual([
      "content",
      "wallet",
      "payments",
      "commerce",
      "engagement",
    ]);
  });

  it("refuses a module without what it needs, and says what to set — never adds it (AC3)", () => {
    expect(() => ids("commerce")).toThrow(
      "commerce requires content — set QUARKINO_MODULES=content,wallet,payments,commerce",
    );
    expect(() => ids("commerce,engagement")).toThrow(
      "commerce requires content; engagement requires content — " +
        "set QUARKINO_MODULES=content,wallet,payments,commerce,engagement",
    );
  });

  it("enables a dependency a module brings when it is not named, and says which (T80.2 AC3, T81.7 AC2)", () => {
    // What an instance wrote before the wallet was a module of its own, and
    // before payments were (M81 T81.7 AC2).
    const selection = resolveModuleSelection("content,commerce");
    expect(selection.ids).toEqual(["content", "wallet", "payments", "commerce"]);
    expect(selection.implied).toEqual(["wallet", "payments"]);
    expect(selection.modules.map((module) => module.id)).toEqual(selection.ids);
    expect(selection.disabled.map((module) => module.id)).toEqual([
      "engagement",
      "chat_bots",
      "helpdesk",
    ]);
    // Named, it is not implied; and bringing one dependency excuses no other.
    expect(resolveModuleSelection("content,wallet,payments,commerce").implied).toEqual([]);
    // What a 1.1 instance wrote: the wallet named, payments not yet a module.
    expect(resolveModuleSelection("content,wallet,commerce").implied).toEqual(["payments"]);
    expect(() => ids("commerce")).toThrow("commerce requires content");
    // Payments bring nothing: named alone, the wallet they credit is asked for.
    expect(() => ids("payments")).toThrow(
      "payments requires wallet — set QUARKINO_MODULES=wallet,payments",
    );
  });

  it("brings only what a module says it brings, however deep the dependency", () => {
    const ledger = defineModule({ id: "ledger", label: "l", description: "l" });
    const base = defineModule({ id: "base", label: "b", description: "b" });
    const shop = defineModule({
      id: "shop",
      label: "s",
      description: "s",
      dependsOn: ["base", "ledger"],
      brings: ["ledger"],
    });
    const registry = buildModuleRegistry(defineKernel({ label: "k", description: "k" }), [
      ledger,
      base,
      shop,
    ]);
    expect(resolveModuleSelection("base,shop", registry).implied).toEqual(["ledger"]);
    expect(() => resolveModuleSelection("ledger,shop", registry)).toThrow(
      "shop requires base — set QUARKINO_MODULES=ledger,base,shop",
    );
    expect(() =>
      defineModule({ id: "odd", label: "o", description: "o", dependsOn: [], brings: ["ledger"] }),
    ).toThrow('brings "ledger", which it does not depend on');
  });

  it("refuses an unknown id and lists the known ones (AC4)", () => {
    expect(() => ids("content,shop")).toThrow(
      "QUARKINO_MODULES names an unknown module: shop. " +
        "The modules this core has are: chat_bots, commerce, content, engagement, helpdesk, payments, wallet.",
    );
    expect(() => ids("shop,blog")).toThrow("unknown modules: shop, blog.");
  });

  it("reads whitespace, repetition and letter case as nothing (AC5)", () => {
    const messy = resolveModuleSelection(" Content , content ");
    expect(messy.ids).toEqual(["content"]);
    expect(messy).toEqual(resolveModuleSelection("content"));
    expect(ids("content,,commerce,")).toEqual(["content", "wallet", "payments", "commerce"]);
  });

  it("🔴 reads a blank variable as an unset one: that is how a stack hands on what nobody set", () => {
    for (const raw of ["", "  "]) {
      expect(resolveModuleSelection(raw), JSON.stringify(raw)).toEqual(
        resolveModuleSelection(undefined),
      );
    }
  });

  it("refuses a list that names nothing: that is a mistake, not a request", () => {
    for (const raw of [",", " , "]) {
      expect(() => ids(raw), JSON.stringify(raw)).toThrow(
        "QUARKINO_MODULES is set but names no module. Unset it to run the default modules, or " +
          "list the ones this instance runs: content,wallet,payments,commerce,engagement.",
      );
    }
  });

  it("refuses the kernel by name: it is always present", () => {
    expect(() => ids("kernel,content")).toThrow(
      'QUARKINO_MODULES names "kernel", which is not a module: it is always present.',
    );
  });

  it("suggests the whole closure when a dependency is two levels down", () => {
    const content = defineModule({ id: "content", label: "c", description: "c" });
    const commerce = defineModule({
      id: "commerce",
      label: "m",
      description: "m",
      dependsOn: ["content"],
    });
    const marketplace = defineModule({
      id: "marketplace",
      label: "p",
      description: "p",
      dependsOn: ["commerce"],
    });
    const registry = buildModuleRegistry(defineKernel({ label: "k", description: "k" }), [
      content,
      commerce,
      marketplace,
    ]);
    expect(() => resolveModuleSelection("marketplace", registry)).toThrow(
      "marketplace requires commerce — set QUARKINO_MODULES=content,commerce,marketplace",
    );
  });

  it("returns a frozen selection", () => {
    const selection = resolveModuleSelection("content");
    expect(Object.isFrozen(selection)).toBe(true);
    expect(Object.isFrozen(selection.ids)).toBe(true);
    expect(Object.isFrozen(selection.disabled)).toBe(true);
  });

  it("knows every module it was chosen from, enabled or not, in dependency order (D76.4)", () => {
    const selection = resolveModuleSelection("content,engagement");
    expect(selection.known.map((unit) => unit.id)).toEqual([
      "kernel",
      "content",
      "wallet",
      "payments",
      "commerce",
      "engagement",
      "chat_bots",
      "helpdesk",
    ]);
    // The same units the selection runs, not copies of them.
    expect(selection.known).toEqual(expect.arrayContaining([...selection.units]));
    expect(selection.known).toContain(selection.disabled[0]);
    expect(Object.isFrozen(selection.known)).toBe(true);
  });

  it("names every module it leaves out, which the worker cleans up after (T70.5)", () => {
    const disabled = (raw: string | undefined) =>
      resolveModuleSelection(raw).disabled.map((module) => module.id);
    // The opt-in modules are left out by an instance that names nothing (M81 T81.16).
    expect(disabled(undefined)).toEqual(["chat_bots", "helpdesk"]);
    expect(disabled("content")).toEqual([
      "wallet",
      "payments",
      "commerce",
      "engagement",
      "chat_bots",
      "helpdesk",
    ]);
    expect(disabled("content,engagement")).toEqual([
      "wallet",
      "payments",
      "commerce",
      "chat_bots",
      "helpdesk",
    ]);
    // Enabled and disabled are the core's modules, split: none twice, none lost.
    const selection = resolveModuleSelection("content,commerce");
    expect([...selection.modules, ...selection.disabled].map((module) => module.id).sort()).toEqual(
      MODULES.modules.map((module) => module.id).sort(),
    );
  });
});

describe("selectModules — the same rules, in code's words", () => {
  it('takes "all" and a list', () => {
    // Every module the core knows, the opt-in ones among them (M81 T81.16).
    expect(selectModules("all").ids).toEqual([
      "content",
      "wallet",
      "payments",
      "commerce",
      "engagement",
      "chat_bots",
      "helpdesk",
    ]);
    expect(selectModules(["commerce", "content"]).ids).toEqual([
      "content",
      "wallet",
      "payments",
      "commerce",
    ]);
  });

  it("knows a module from outside the core that it was passed", () => {
    const sample = defineModule({
      id: "sample",
      label: "Sample",
      description: "A module from outside the core.",
      dependsOn: ["content"],
    });
    const selection = selectModules(["content", sample]);
    expect(selection.known.map((unit) => unit.id)).toEqual([
      "kernel",
      "content",
      "wallet",
      "payments",
      "commerce",
      "engagement",
      "chat_bots",
      "helpdesk",
      "sample",
    ]);
    expect(selection.known).toContain(sample);
  });

  it("says what to pass rather than what to set", () => {
    expect(() => selectModules(["commerce"])).toThrow(
      'commerce requires content — pass modules: ["content", "wallet", "payments", "commerce"]',
    );
    expect(() => selectModules([])).toThrow("modules names no module");
  });
});

describe("logModuleSelection", () => {
  it("writes the one boot line both processes share (AC7), with what they run (T74.5 AC8)", () => {
    const lines: Array<{ object: object; message: string }> = [];
    logModuleSelection(
      { info: (object, message) => lines.push({ object, message }) },
      resolveModuleSelection("content,wallet,payments,commerce"),
      { version: "1.2.3", commit: "0123456789abcdef0123456789abcdef01234567", buildDate: null },
    );
    expect(lines).toEqual([
      {
        object: {
          version: "1.2.3",
          commit: "0123456789abcdef0123456789abcdef01234567",
          modules: ["content", "wallet", "payments", "commerce"],
        },
        message: "version=1.2.3 commit=0123456789ab modules=[content,wallet,payments,commerce]",
      },
    ]);
  });

  it("adds a second line for what a dependency enabled, and none when everything was named", () => {
    const lines: string[] = [];
    logModuleSelection(
      { info: (_object, message) => lines.push(message) },
      resolveModuleSelection("content,commerce"),
      { version: "1.2.3", commit: "0123456789abcdef0123456789abcdef01234567", buildDate: null },
    );
    expect(lines).toEqual([
      "version=1.2.3 commit=0123456789ab modules=[content,wallet,payments,commerce]",
      "enabled by dependency, not named: wallet, payments. Name them in QUARKINO_MODULES to make the list say what runs.",
    ]);
  });
});
