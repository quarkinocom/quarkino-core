import "dotenv/config";
import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * How long a process takes to reload the instance's message overrides at the
 * cap (#20 D14, ADR D-012 E: under 50 ms for 5,000 rows).
 *
 * Against a real database (`DATABASE_URL`, a perf database, never dev) and the
 * BUILT loader under `--dist`: it writes `--rows` sound overrides over real
 * keys of the composed catalogues, times `loadMessageOverrides` `--reps` times
 * after a warm-up, prints the median and the slowest, and removes the rows it
 * wrote. The stamp read is part of the reload, so Redis (`REDIS_URL`) is too.
 *
 *   DATABASE_URL=…/quarkino_perf node --import tsx scripts/perf/message-override-reload-bench.ts --dist dist
 */

const { values } = parseArgs({
  options: {
    dist: { type: "string", default: "dist" },
    rows: { type: "string", default: "5000" },
    reps: { type: "string", default: "21" },
  },
});
const dist = resolve(values.dist!);
const load = <T>(path: string) => import(pathToFileURL(resolve(dist, path)).href) as Promise<T>;

if (!/perf/.test(process.env.DATABASE_URL ?? "")) {
  throw new Error("point DATABASE_URL at a perf database: this writes and deletes rows");
}

const { installProcessComposition } = await load<{
  installProcessComposition(composition: unknown): void;
}>("modules/composed.js");
const { instanceComposition } = await load<{ instanceComposition(): { composition: unknown } }>(
  "cli/instance-composition.js",
);
installProcessComposition(instanceComposition().composition);
const { prisma } = await load<{
  prisma: {
    messageOverride: {
      createMany(args: unknown): Promise<unknown>;
      deleteMany(args: unknown): Promise<{ count: number }>;
    };
    $disconnect(): Promise<void>;
  };
}>("database/prisma.js");
const { catalogKeys, baseMessageFor } = await load<{
  catalogKeys(locale: string): string[];
  baseMessageFor(locale: string, key: string): string | undefined;
}>("i18n/message-catalog.js");
const { digestOf } = await load<{ digestOf(text: string): string }>(
  "services/i18n/message-override-rules.js",
);
const { loadMessageOverrides } = await load<{
  loadMessageOverrides(): Promise<{ rows: number; applied: number; tookMs: number }>;
}>("services/i18n/message-override-runtime.js");

const MARK = "[perf-reload] ";
const keys = catalogKeys("en").sort();
const wanted = Number(values.rows);
const rows: { locale: string; key: string; message: string; baseDigest: string }[] = [];
for (const locale of ["fa", "en"]) {
  for (const key of keys) {
    if (rows.length >= wanted) break;
    const base = baseMessageFor(locale, key) ?? "";
    // The base's own text, marked: a sound override with the base's placeholders.
    rows.push({ locale, key, message: `${MARK}${base}`, baseDigest: digestOf(base) });
  }
}
await prisma.messageOverride.deleteMany({ where: { message: { startsWith: MARK } } });
await prisma.messageOverride.createMany({ data: rows });
try {
  const timings: number[] = [];
  let last = { rows: 0, applied: 0, tookMs: 0 };
  for (let rep = 0; rep < Number(values.reps) + 1; rep++) {
    last = await loadMessageOverrides();
    if (rep > 0) timings.push(last.tookMs);
  }
  timings.sort((a, b) => a - b);
  console.log(
    JSON.stringify({
      dist: values.dist,
      rows: last.rows,
      applied: last.applied,
      medianMs: Number(timings[Math.floor(timings.length / 2)]!.toFixed(1)),
      slowestMs: Number(timings[timings.length - 1]!.toFixed(1)),
      fastestMs: Number(timings[0]!.toFixed(1)),
    }),
  );
} finally {
  await prisma.messageOverride.deleteMany({ where: { message: { startsWith: MARK } } });
  await prisma.$disconnect();
  process.exit(0);
}
