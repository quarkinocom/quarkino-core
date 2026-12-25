import { faker } from "@faker-js/faker";
import type { PrismaClient } from "../../src/generated/prisma/client.js";
import {
  chunksOf,
  resolveOrder,
  seedRandom,
  type FactoryContext,
} from "../../prisma/factories/define.js";
import { factories, getFactory } from "../../prisma/factories/index.js";
import { assertEmptyForDemo, isReservedEmail, type InstanceOccupancy } from "./plan.js";
import { installInstance } from "../../src/data/install.js";
import { TOUR_TYPE_KEY } from "../../src/services/content/onboarding/onboarding.service.js";
import { PROFILES } from "../../src/cli/install.js";
import { seedDemoContent } from "./demo-content.js";
import { DEMO_HELPDESK_RECIPE, seedDemoHelpdesk } from "./demo-helpdesk.js";
import { defaultModuleIds } from "../../src/modules/selection.js";

/**
 * A demo instance somebody can open (M62b T62.6, #28).
 *
 * ## What this is, and what it deliberately is not
 *
 * It is the ordinary install plus enough invented data that every admin screen
 * has something on it. It is NOT a second seeder: the install comes from
 * `installInstance`, the volume from the M30 factories, and this file is only
 * the composition and the handful of records that make the composition
 * coherent — a shop with orders in it rather than a shop with rows in it.
 *
 * A second set of fixture builders is the failure mode the task names (AC5),
 * and it is a slow one: the copies drift, and the demo starts showing a shape
 * the product no longer has.
 *
 * ## 🔒 Nothing here is real
 *
 * Every address is on an RFC-reserved domain, so no demo instance can ever
 * email a person, and the admin password is generated per run and printed once
 * — there is no credential in this file to leak or to reuse (AC4).
 */

/** The demo's own operator. Reserved domain, so it can never be a real person. */
export const DEMO_ADMIN_EMAIL = "demo.admin@demo.test";

/** How much of each generated model a demo carries — enough to look inhabited. */
export const DEMO_VOLUME: Record<string, number> = {
  user: 24,
  entry: 40,
  translation: 40,
  order: 30,
};

export interface DemoOptions {
  seed: number;
  locale: "en" | "fa";
}

export interface DemoResult {
  adminEmail: string;
  /** Printed once by the runner. Never stored anywhere but the hash. */
  adminPassword: string;
  counts: Record<string, number>;
}

/** What the emptiness guard measures (AC2, half two). */
export async function measureOccupancy(prisma: PrismaClient): Promise<InstanceOccupancy> {
  const [orders, users] = await Promise.all([
    prisma.order.count(),
    prisma.user.findMany({ select: { email: true } }),
  ]);
  const authoredEntries = await prisma.entry.count({
    where: { NOT: { slug: { startsWith: "dummy-entry-" } } },
  });
  return {
    orders,
    authoredEntries,
    realUsers: users.filter((user) => !user.email || !isReservedEmail(user.email)).length,
  };
}

/** The recipes a demo is installed with: the dev profile, every first-party recipe. */
export const DEMO_RECIPES = PROFILES.dev!;

/**
 * The modules a demo runs: what an instance runs when it names none, and the
 * opt-in `helpdesk` (#182, #183), so the panel's desk screens have a desk to
 * draw from. The demo's own choice, made here and nowhere else: what a real
 * instance runs by default (`defaultModuleIds`, `QUARKINO_MODULES` unset) is
 * unchanged, and a real install names the helpdesk or goes without it.
 *
 * The seeder installs with it and composes with it; the API and the worker that
 * serve the demo read only `QUARKINO_MODULES`, so the runner prints the value
 * to start them with ({@link demoModulesVariable}).
 */
export const DEMO_MODULES: readonly string[] = Object.freeze([
  ...defaultModuleIds().filter((id) => id !== "helpdesk"),
  "helpdesk",
]);

/** `QUARKINO_MODULES=…` for the API and the worker that serve a demo. */
export const demoModulesVariable = (): string => `QUARKINO_MODULES=${DEMO_MODULES.join(",")}`;

/**
 * Fill an empty instance so that a demo of it is worth opening.
 *
 * The install is `installInstance` (M71 T71.10) with the dev profile's
 * recipes: a demo that diverges from the real install is a demo of something
 * else. Its operator is the install's owner, on a reserved domain, with the
 * password bootstrap generates and returns once. 🔒 The inputs are given, never
 * read from the environment: on a developer's machine `ADMIN_EMAIL` is a real
 * address, and a demo box must not hold it or hand its login to whoever opens
 * the demo.
 */
export async function seedDemoInstance(
  prisma: PrismaClient,
  options: DemoOptions,
): Promise<DemoResult> {
  assertEmptyForDemo(await measureOccupancy(prisma));

  // 1. The install, and the demo's own operator with it. A demo is a demo
  //    wherever it runs, so its demo recipes are allowed in production too.
  //    The helpdesk's recipe comes last: its accounts, its two features on and
  //    the timings that keep its chats alive between two looks (#183).
  const installed = await installInstance(prisma, {
    bootstrap: { owner: { email: DEMO_ADMIN_EMAIL } },
    recipes: [...DEMO_RECIPES, DEMO_HELPDESK_RECIPE],
    modules: DEMO_MODULES,
    allowDemo: true,
  });
  if (installed.bootstrap.alreadyBootstrapped || !installed.bootstrap.owner.generatedPassword) {
    throw new Error("A demo is built on a fresh instance: this one was installed already.");
  }
  const adminPassword = installed.bootstrap.owner.generatedPassword;
  seedRandom(options.seed);

  // 2. Volume, through the existing factories (AC5).
  const counts = await generate(prisma, options);

  // 3. The records that make the volume a SHOP rather than a table.
  await seedDemoTour(prisma);
  await seedDemoContent(prisma);
  // 4. The helpdesk at work: on the teams and the widget the content seeded.
  await seedDemoHelpdesk(prisma, DEMO_ADMIN_EMAIL);

  return { adminEmail: DEMO_ADMIN_EMAIL, adminPassword, counts };
}

/**
 * Three tour steps, authored the way an instance would author them (T62.7).
 *
 * The type is the kernel's reference data and carries NO steps, deliberately — a
 * shipped tour would be this repository's onboarding shown to somebody else's
 * customers. A demo is exactly where steps belong: invented, obviously so, and
 * thrown away with the database.
 */
async function seedDemoTour(prisma: PrismaClient): Promise<void> {
  const type = await prisma.contentType.findUnique({ where: { key: TOUR_TYPE_KEY } });
  if (!type) return;

  const steps = [
    { key: "welcome", title: "Welcome to the demo", target: "#dashboard", feature: null },
    {
      key: "catalogue",
      title: "Your catalogue lives here",
      target: "#catalog",
      feature: "catalog",
    },
    { key: "orders", title: "Orders arrive here", target: "#orders", feature: "checkout" },
  ];
  for (const [index, step] of steps.entries()) {
    const slug = `tour-${step.key}`;
    if (await prisma.entry.findFirst({ where: { contentTypeId: type.id, slug, locale: "en" } })) {
      continue;
    }
    await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: step.title,
        slug,
        urlEncode: slug,
        locale: "en",
        status: "PUBLISHED",
        publishedAt: new Date(),
        sortOrder: index,
        data: {
          step_key: step.key,
          step_body: `${step.title}. This is demo copy, and an instance rewrites it.`,
          step_target: step.target,
          ...(step.feature ? { step_feature: step.feature } : {}),
        },
      },
    });
  }
}

/** The M30 generator's own loop, at demo volume. */
async function generate(
  prisma: PrismaClient,
  options: DemoOptions,
): Promise<Record<string, number>> {
  const order = resolveOrder(Object.keys(DEMO_VOLUME), factories);
  const refs: Record<string, string[]> = {};
  const created: Record<string, number> = {};

  for (const model of order) {
    const factory = getFactory(model);
    for (const need of factory.needs ?? []) {
      if (!refs[need]) {
        refs[need] = (
          await delegate(prisma, need).findMany({ select: { id: true }, take: 1_000 })
        ).map((row) => row.id);
      }
    }
    const total = DEMO_VOLUME[model] ?? 0;
    let made = 0;
    for (const size of chunksOf(total, factory.chunkSize ?? 5_000)) {
      const rows = Array.from({ length: size }, (_, i) => {
        const context: FactoryContext = {
          sequence: made + i,
          faker,
          locale: options.locale,
          refs,
        };
        return factory.build(context);
      });
      await delegate(prisma, model).createMany({ data: rows, skipDuplicates: true });
      made += size;
    }
    created[model] = made;
    refs[model] = (
      await delegate(prisma, model).findMany({ select: { id: true }, take: 1_000 })
    ).map((row) => row.id);
  }
  return created;
}

type Delegate = {
  createMany(args: { data: unknown[]; skipDuplicates?: boolean }): Promise<{ count: number }>;
  findMany(args: unknown): Promise<{ id: string }[]>;
};

const delegate = (prisma: PrismaClient, model: string): Delegate => {
  const found = (prisma as unknown as Record<string, Delegate | undefined>)[model];
  if (!found) throw new Error(`"${model}" is not a Prisma model on this client.`);
  return found;
};
