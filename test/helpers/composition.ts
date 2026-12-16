import type { MessageCatalogue } from "../../src/i18n/catalogue.js";

/**
 * Compose the first-party registries for the code this file runs outside an
 * app (M76 T76.2, D76.4).
 *
 * A registry whose entries are the modules' keeps no list of its own, and
 * refuses to answer where nothing is composed (`NothingComposedError`). A file
 * that builds an app needs nothing here: `buildApp` installs its composition. A
 * file that calls a service directly composes what it reads, as a NestJS test
 * builds the module it needs (`Test.createTestingModule`), rather than every
 * file paying for every module in a setup file (D76.4 measured a second a
 * file).
 *
 * Await it at the top level, after the file's `vi.mock` calls: the modules it
 * imports are then the mocked ones.
 *
 * Every registered unit, a project's included (#1380): in a fork, a guard over
 * the data registries holds the project's tables as it holds the core's. In
 * the core the project's list is empty and this is the first-party
 * composition, from the light halves.
 */
export async function composeFirstParty(): Promise<void> {
  const [{ installProcessComposition }, { registeredComposition }] = await Promise.all([
    import("../../src/modules/composed.js"),
    import("../../src/modules/first-party-units.js"),
  ]);
  installProcessComposition(registeredComposition());
}

/**
 * Run `fn` in the first-party composition without installing it for the
 * process (M76 D76.4). For a file whose subject is an entry point that composes
 * for itself (`quarkino upgrade`, `quarkino recipe`) and whose setup still calls
 * a service, such as bootstrap: the process stays uncomposed, so what the
 * command reads outside its own composition still fails, as it would in its
 * own process.
 */
export async function inFirstParty<T>(fn: () => Promise<T>): Promise<T> {
  const [{ runInComposition }, { registeredComposition }] = await Promise.all([
    import("../../src/modules/composed.js"),
    import("../../src/modules/first-party-units.js"),
  ]);
  return runInComposition(registeredComposition(), fn);
}

/**
 * The catalogues the core ships and their messages per locale, as the
 * first-party units compose them (M76 D76.4): what a parity or copy test
 * compares with. The kernel keeps no such list; the first-party composition
 * is the only one. Loaded the way `composeFirstParty` is, so a file's mocks
 * hold.
 */
export async function firstPartyI18n(): Promise<{
  catalogues: readonly MessageCatalogue[];
  messages: (locale: string) => Readonly<Record<string, string>>;
}> {
  const [{ firstPartyComposition }, { buildCatalogueTable }] = await Promise.all([
    import("../../src/modules/first-party-units.js"),
    import("../../src/i18n/catalogue.js"),
  ]);
  const catalogues = firstPartyComposition().slot<MessageCatalogue>("messages").entries;
  const { byLocale } = buildCatalogueTable(catalogues);
  return { catalogues, messages: (locale) => byLocale.get(locale) ?? {} };
}
