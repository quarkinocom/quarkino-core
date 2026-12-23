import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * The cost of one `resolveMessage`, in nanoseconds (#20 D14, ADR D-012 E).
 *
 * An HTTP bench reads milliseconds, and a lookup costs a thousandth of one, so
 * the HTTP numbers can only say the request did not get slower. This says by
 * how much the lookup itself did: it loads a BUILT `message-catalog.js` (the
 * one under `--dist`), composes the instance's catalogues as a process does,
 * and times a million lookups over real keys in `fa`, `en` and a locale with
 * no catalogue (the fallback path), seven times, answering the median.
 *
 *   node --import tsx scripts/perf/resolve-message-bench.ts --dist .perf/before/dist
 *   node --import tsx scripts/perf/resolve-message-bench.ts --dist dist --overrides 1000
 *
 * `--overrides N` installs N overrides spread over the keys looked up (only a
 * build that has `installMessageOverrides` can).
 */

interface Catalog {
  resolveMessage(key: string, locale: string, options?: object): string;
  catalogKeys(locale: string): string[];
  installMessageOverrides?(snapshot: ReadonlyMap<string, ReadonlyMap<string, string>>): void;
}

const { values } = parseArgs({
  options: {
    dist: { type: "string", default: "dist" },
    overrides: { type: "string", default: "0" },
    calls: { type: "string", default: "1000000" },
    reps: { type: "string", default: "7" },
  },
});
const dist = resolve(values.dist!);
const load = <T>(path: string) => import(pathToFileURL(resolve(dist, path)).href) as Promise<T>;

const { installProcessComposition } = await load<{
  installProcessComposition(composition: unknown): void;
}>("modules/composed.js");
const { instanceComposition } = await load<{
  instanceComposition(): { composition: unknown };
}>("cli/instance-composition.js");
installProcessComposition(instanceComposition().composition);
const catalog = await load<Catalog>("i18n/message-catalog.js");

const keys = catalog.catalogKeys("en").sort();
const sample = keys.filter((_, index) => index % Math.max(1, Math.floor(keys.length / 512)) === 0);
const locales = ["fa", "en", "zz-qq"];

const overrideCount = Number(values.overrides);
if (overrideCount > 0) {
  if (!catalog.installMessageOverrides) throw new Error("this build has no overrides to install");
  const fa = new Map<string, string>();
  const en = new Map<string, string>();
  for (let index = 0; index < overrideCount; index++) {
    const key = keys[(index * 7) % keys.length]!;
    (index % 2 === 0 ? fa : en).set(key, `override ${index}`);
  }
  catalog.installMessageOverrides(
    new Map([
      ["fa", fa],
      ["en", en],
    ]),
  );
}

const calls = Number(values.calls);
const params = { min: 3, name: "x" };
let sink = 0;
const timings: number[] = [];
for (let rep = 0; rep < Number(values.reps) + 1; rep++) {
  const started = process.hrtime.bigint();
  for (let index = 0; index < calls; index++) {
    const key = sample[index % sample.length]!;
    const locale = locales[index % locales.length]!;
    sink += catalog.resolveMessage(key, locale, { params }).length;
  }
  const elapsed = Number(process.hrtime.bigint() - started);
  if (rep > 0) timings.push(elapsed / calls); // the first is the warm-up
}
timings.sort((a, b) => a - b);
console.log(
  JSON.stringify({
    dist: values.dist,
    overrides: overrideCount,
    keys: keys.length,
    sampled: sample.length,
    calls,
    nsPerCall: Number(timings[Math.floor(timings.length / 2)]!.toFixed(1)),
    nsPerCallRuns: timings.map((t) => Number(t.toFixed(1))),
    sink: sink > 0,
  }),
);
