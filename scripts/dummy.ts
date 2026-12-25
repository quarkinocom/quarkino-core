import "dotenv/config";
import { parseArgs } from "node:util";
import { faker } from "@faker-js/faker";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client.js";
import {
  chunksOf,
  resolveOrder,
  seedRandom,
  type FactoryContext,
} from "../prisma/factories/define.js";
import { factories, getFactory, PROFILES } from "../prisma/factories/index.js";
import {
  assertDemoTarget,
  assertSafeTarget,
  cleanupPlan,
  DEMO_ENV_FLAG,
  countsFor,
  DEFAULT_SEED,
  dummyEntryWhere,
  type DummyOptions,
} from "./dummy/plan.js";
import { DEMO_MODULES, demoModulesVariable, seedDemoInstance } from "./dummy/demo.js";
import { installProcessComposition } from "../src/modules/composed.js";
import { instanceComposition } from "../src/cli/instance-composition.js";
import { composeSelection } from "../src/modules/locales-unit.js";
import { selectModules } from "../src/modules/selection.js";
import { LOCALES_DIR_VARIABLE } from "../src/i18n/locales-directory.js";
import { closeOpenConnections } from "../src/lib/open-connections.js";

/**
 * Generate realistic volume data (M30 T30.4) — the Quark-style dummy generator.
 *
 *   npm run dummy -- --model entry --count 10000 --seed 42
 *   npm run dummy -- --profile large --locale fa
 *   npm run dummy -- --clean --model entry
 *   ALLOW_DEMO_SEED=1 npm run dummy -- --demo        # a whole demo instance
 *
 * Deliberately NOT part of `npm run prisma:seed`: the seed is what a fresh
 * white-label instance runs on install and must stay small and meaningful. This
 * is a tool you point at a dev, test or perf database on purpose.
 *
 * Safety is the point, not a nicety. It refuses to run in production, refuses a
 * database whose name is not obviously disposable, and only ever deletes rows it
 * can prove it created.
 */
async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      model: { type: "string" },
      count: { type: "string" },
      profile: { type: "string" },
      locale: { type: "string", default: "en" },
      seed: { type: "string" },
      clean: { type: "boolean", default: false },
      force: { type: "boolean", default: false },
      demo: { type: "boolean", default: false },
    },
  });

  // What this instance runs, composed as the app composes it: the registries
  // the services read are the modules' (M76 D76.4). A demo runs its own set,
  // the helpdesk included (`DEMO_MODULES`), whatever `QUARKINO_MODULES` says.
  installProcessComposition(
    values.demo
      ? composeSelection(
          selectModules(DEMO_MODULES),
          process.env[LOCALES_DIR_VARIABLE] || undefined,
        )
      : instanceComposition().composition,
  );

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is not set.");

  // Every guard runs BEFORE a client is opened, let alone a write transaction.
  // `--demo` takes the stricter pair: the ordinary target check plus a flag
  // `--force` cannot waive, so no single argument stands between a real
  // database and an invented shop (M62b T62.6 AC2).
  if (values.demo) {
    assertDemoTarget({
      databaseUrl,
      nodeEnv: process.env.NODE_ENV,
      force: values.force ?? false,
      demoFlag: process.env[DEMO_ENV_FLAG],
    });
  } else {
    assertSafeTarget({
      databaseUrl,
      nodeEnv: process.env.NODE_ENV,
      force: values.force ?? false,
    });
  }

  const options: DummyOptions = {
    model: values.model,
    count: values.count ? Number(values.count) : undefined,
    profile: values.profile,
    locale: values.locale === "fa" ? "fa" : "en",
    seed: values.seed ? Number(values.seed) : DEFAULT_SEED,
  };

  const adapter = new PrismaPg({ connectionString: databaseUrl });
  const prisma = new PrismaClient({ adapter });

  try {
    if (values.clean) {
      await clean(prisma, options.model);
      return;
    }
    if (values.demo) {
      const result = await seedDemoInstance(prisma, {
        seed: options.seed,
        locale: options.locale,
      });
      const rule = "=".repeat(66);
      // Printed once, and stored only as an argon2 hash. There is no credential
      // in the repository for this account, which is the point of generating it.
      console.log(`\n${rule}`);
      console.log(`Demo instance ready. Sign in at /admin as:`);
      console.log(`  ${result.adminEmail}`);
      console.log(`  ${result.adminPassword}`);
      console.log(`Serve it with the API and the worker started with:`);
      console.log(`  ${demoModulesVariable()}`);
      console.log(
        `Generated: ${Object.entries(result.counts)
          .map(([m, n]) => `${m}×${n}`)
          .join(", ")}`,
      );
      console.log(`${rule}\n`);
      return;
    }
    await generate(prisma, options);
  } finally {
    await prisma.$disconnect();
    // The helpdesk's services publish and enqueue through Redis.
    await closeOpenConnections();
  }
}

type PrismaDelegate = {
  createMany(args: { data: unknown[]; skipDuplicates?: boolean }): Promise<{ count: number }>;
  findMany(args: unknown): Promise<{ id: string }[]>;
  deleteMany(args: unknown): Promise<{ count: number }>;
  count(args?: unknown): Promise<number>;
};

const delegate = (prisma: PrismaClient, model: string): PrismaDelegate => {
  const found = (prisma as unknown as Record<string, PrismaDelegate | undefined>)[model];
  if (!found) throw new Error(`"${model}" is not a Prisma model on this client.`);
  return found;
};

async function generate(prisma: PrismaClient, options: DummyOptions): Promise<void> {
  const counts = countsFor(options, PROFILES);
  const order = resolveOrder(Object.keys(counts), factories);
  seedRandom(options.seed);

  console.log(
    `Generating with seed ${options.seed} (locale ${options.locale}): ` +
      order.map((m) => `${m}×${counts[m]}`).join(", "),
  );

  /** Ids of everything generated so far, so a factory can reference its deps. */
  const refs: Record<string, string[]> = {};

  for (const model of order) {
    const factory = getFactory(model);
    // A dependency the user did not ask to generate still has to be satisfiable,
    // so fall back to rows already in the database.
    for (const need of factory.needs ?? []) {
      if (!refs[need]) {
        refs[need] = (
          await delegate(prisma, need).findMany({ select: { id: true }, take: 5_000 })
        ).map((r) => r.id);
        if (!refs[need].length) {
          throw new Error(
            `"${model}" needs "${need}", and none exist. Generate "${need}" first, ` +
              `or include it: --model ${need}`,
          );
        }
      }
    }

    const total = counts[model] ?? 0;
    let created = 0;
    for (const size of chunksOf(total, factory.chunkSize ?? 5_000)) {
      const rows = Array.from({ length: size }, (_, i) => {
        const context: FactoryContext = {
          sequence: created + i,
          faker,
          locale: options.locale,
          refs,
        };
        return factory.build(context);
      });
      await delegate(prisma, model).createMany({ data: rows, skipDuplicates: true });
      created += size;
      process.stdout.write(`\r  ${model}: ${created}/${total}`);
    }
    process.stdout.write(`\r  ${model}: ${created}/${total}\n`);

    refs[model] = (
      await delegate(prisma, model).findMany({ select: { id: true }, take: 20_000 })
    ).map((r) => r.id);
  }

  await verifyCoherence(prisma, order);
}

/**
 * A generated graph is only useful if it is referentially coherent — an order
 * line pointing at nothing exercises no realistic plan. Checked after the run
 * rather than assumed.
 */
async function verifyCoherence(prisma: PrismaClient, models: string[]): Promise<void> {
  const problems: string[] = [];
  if (models.includes("order")) {
    const orphans = await prisma.order.count({
      where: { userId: { not: null }, user: { is: null } },
    });
    if (orphans) problems.push(`${orphans} orders reference a missing user`);
  }
  if (models.includes("entry")) {
    // `contentTypeId` is non-nullable, so a broken reference cannot exist as a
    // null — it would have failed the insert. What is worth checking is that
    // every generated entry landed against a content type that is really there.
    const generated = await prisma.entry.count({ where: dummyEntryWhere });
    const resolved = await prisma.entry.count({
      where: { ...dummyEntryWhere, contentType: { isNot: undefined } },
    });
    if (generated !== resolved) {
      problems.push(`${generated - resolved} entries reference a missing content type`);
    }
  }
  if (problems.length) throw new Error(`Generated data is not coherent: ${problems.join("; ")}`);
  console.log("Coherence check passed.");
}

/**
 * Remove only what the generator made. Every predicate matches the tag the
 * factories write — never a broad "delete recent rows", which would take real
 * data with it.
 */
async function clean(prisma: PrismaClient, model?: string): Promise<void> {
  // Translations carry no tag of their own, so the ids of the generated entries
  // they belong to are looked up first — that is the only way to delete them
  // without a predicate broad enough to catch real rows.
  const dummyEntryIds = (
    await prisma.entry.findMany({ where: dummyEntryWhere, select: { id: true } })
  ).map((e) => e.id);

  const plan = cleanupPlan(model, dummyEntryIds);
  for (const step of plan) {
    const result = await delegate(prisma, step.model).deleteMany({ where: step.where });
    console.log(`  removed ${result.count} ${step.model} rows`);
  }
  console.log("Clean complete — only tagged rows were removed.");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
