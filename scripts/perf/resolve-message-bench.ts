import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * The cost of one `resolveMessage`, in nanoseconds (#20 D14, ADR D-012 E).
 *
 * An HTTP bench reads milliseconds, and a lookup costs a thousandth of one, so
 * the HTTP numbers can only say the request did not get slower. This says by
 * how much the lookup itself did. It loads each BUILT `message-catalog.js`
 * named by `--build name=dir[@overrides]` into one process, each composing the
 * instance's catalogues as a process does, and times lookups over real keys in
 * `fa`, `en` and a locale with no catalogue (the fallback path).
 *
 * The builds run in alternating batches, in an order that changes each round,
 * so a busy machine slows them alike. Each build's answer is its median
 * nanoseconds per call, and, against the first build, the median of the
 * per-round ratios: the number to trust on a loaded machine.
 *
 *   node --import tsx scripts/perf/resolve-message-bench.ts \
 *     --build before=.perf/before/dist --build after=dist --build after-1000=dist@1000
 *
 * `@N` installs N overrides spread over the keys looked up (only a build that
 * has `installMessageOverrides` can).
 */

interface Catalog {
  resolveMessage(key: string, locale: string, options?: object): string;
  catalogKeys(locale: string): string[];
  installMessageOverrides?(snapshot: ReadonlyMap<string, ReadonlyMap<string, string>>): void;
  baseMessage?(locale: string, key: string): string | undefined;
}

const { values } = parseArgs({
  options: {
    build: { type: "string", multiple: true, default: ["after=dist"] },
    calls: { type: "string", default: "200000" },
    rounds: { type: "string", default: "30" },
    // `zz-qq` has no catalogue, nor has its parent `zz`: the fallback path.
    locales: { type: "string", default: "fa,en,zz-qq" },
  },
});

interface Build {
  name: string;
  catalog: Catalog;
  timings: number[];
}

async function loadBuild(spec: string): Promise<Build> {
  const [name, rest] = spec.split("=") as [string, string];
  const [dir, count] = rest.split("@") as [string, string | undefined];
  // Each build is a directory of its own, so each is a module graph of its own:
  // copy a build to measure it twice (with and without overrides).
  const load = <T>(path: string) => import(pathToFileURL(resolve(dir, path)).href) as Promise<T>;
  const { installProcessComposition } = await load<{
    installProcessComposition(composition: unknown): void;
  }>("modules/composed.js");
  const { instanceComposition } = await load<{
    instanceComposition(): { composition: unknown };
  }>("cli/instance-composition.js");
  installProcessComposition(instanceComposition().composition);
  const catalog = await load<Catalog>("i18n/message-catalog.js");
  const overrides = Number(count ?? 0);
  if (overrides > 0) {
    if (!catalog.installMessageOverrides) throw new Error(`${name} has no overrides to install`);
    const keys = catalog.catalogKeys("en").sort();
    const fa = new Map<string, string>();
    const en = new Map<string, string>();
    for (let index = 0; index < overrides; index++) {
      const key = keys[(index * 7) % keys.length]!;
      const locale = index % 2 === 0 ? "fa" : "en";
      // The base's own text, so an override costs what the base costs to
      // interpolate and only the lookup differs.
      (locale === "fa" ? fa : en).set(key, catalog.baseMessage?.(locale, key) ?? key);
    }
    catalog.installMessageOverrides(
      new Map([
        ["fa", fa],
        ["en", en],
      ]),
    );
  }
  return { name, catalog, timings: [] };
}

const builds: Build[] = [];
for (const spec of values.build!) builds.push(await loadBuild(spec));

// The keys every build has: the first build's, which is the older one.
const keys = builds[0]!.catalog.catalogKeys("en").sort();
const sample = keys.filter((_, index) => index % Math.max(1, Math.floor(keys.length / 512)) === 0);
const locales = values.locales!.split(",");
const calls = Number(values.calls);
const params = { min: 3, name: "x" };
let sink = 0;

function batch(catalog: Catalog): number {
  const started = process.hrtime.bigint();
  for (let index = 0; index < calls; index++) {
    const key = sample[index % sample.length]!;
    const locale = locales[index % locales.length]!;
    sink += catalog.resolveMessage(key, locale, { params }).length;
  }
  return Number(process.hrtime.bigint() - started) / calls;
}

for (const build of builds) batch(build.catalog); // warm-up, discarded
const rounds = Number(values.rounds);
for (let round = 0; round < rounds; round++) {
  const order = round % 2 === 0 ? builds : [...builds].reverse();
  for (const build of order) build.timings.push(batch(build.catalog));
}

const median = (list: readonly number[]) => [...list].sort((a, b) => a - b)[list.length >> 1]!;
const first = builds[0]!;
console.log(
  JSON.stringify({
    sampled: sample.length,
    callsPerBatch: calls,
    rounds,
    builds: builds.map((build) => ({
      name: build.name,
      nsPerCall: Number(median(build.timings).toFixed(1)),
      fastestNs: Number(Math.min(...build.timings).toFixed(1)),
      ratioToFirst: Number(
        median(build.timings.map((time, round) => time / first.timings[round]!)).toFixed(3),
      ),
    })),
    sink: sink > 0,
  }),
);
