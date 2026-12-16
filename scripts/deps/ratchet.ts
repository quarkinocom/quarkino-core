import type { Measurement } from "./measure.js";

/**
 * The ratchet (M76 T76.1): what the tree may hold, by member, so it can only
 * shrink. A count would let one edge removed pay for another added; a list of
 * members names the file that grew it (the M62b lesson: a pinned count must
 * record its members).
 *
 * A kernel → module import is not in it (M76 T76.8). The count reached zero,
 * so the rule is hard: the tree holds none, the ratchet has no list of them to
 * write one into, and `--tighten` cannot take one down.
 */

export interface Ratchet {
  runtimeCycles: string[][];
  moduleInternals: string[];
  rootReach: string[];
  /** Absent from a ratchet file written before #1310, which held none. */
  tableReads?: string[];
  /** Absent from a ratchet file written before #1392. */
  undeclaredDependencies?: string[];
}

const LISTS = ["moduleInternals", "rootReach", "tableReads", "undeclaredDependencies"] as const;
const LABEL: Record<(typeof LISTS)[number], string> = {
  moduleInternals: "a module → module-internal import",
  rootReach: "a file that reaches a composition root",
  tableReads: "a read of another module's table through the Prisma client",
  undeclaredDependencies:
    "an import of the public entry of a module the importer does not depend on",
};

const cycleFiles = (cycles: readonly (readonly string[])[]) => new Set(cycles.flat());
const largest = (cycles: readonly (readonly string[])[]) =>
  Math.max(0, ...cycles.map((cycle) => cycle.length));
const minus = (a: Iterable<string>, b: ReadonlySet<string>) => [...a].filter((x) => !b.has(x));

export interface Verdict {
  /** The tree grew past the ratchet: a new edge, a file newly in a cycle, a larger cycle. */
  grown: string[];
  /** The ratchet holds what the tree no longer has: `--tighten` writes it down. */
  stale: string[];
  /** The ratchet file holds more than it did at the base: an increase written by hand (AC4). */
  loosened: string[];
  /** What no ratchet allows: the kernel importing a module, or a baseline of one (T76.8). */
  forbidden: string[];
}

/** The hard rule (T76.8): no kernel → module import in the tree, and none listed. */
function forbiddenIn(measured: Measurement, ratchet: Ratchet): string[] {
  const listed = (ratchet as { kernelToModule?: unknown }).kernelToModule;
  return [
    ...measured.kernelToModule.map((edge) => `the kernel imports a module: ${edge}`),
    ...(Array.isArray(listed) && listed.length > 0
      ? [
          "the ratchet lists kernel → module imports, and the rule has no baseline: " +
            listed.join(", "),
        ]
      : []),
  ];
}

/** The tree against the ratchet, and the ratchet against the base's, when there is one. */
export function judge(measured: Measurement, ratchet: Ratchet, base?: Ratchet | null): Verdict {
  const grown: string[] = [];
  const stale: string[] = [];
  const loosened: string[] = [];
  const forbidden = forbiddenIn(measured, ratchet);
  for (const list of LISTS) {
    const allowed = new Set(ratchet[list]);
    const present = new Set(measured[list]);
    for (const edge of minus(present, allowed)) grown.push(`${LABEL[list]} is new: ${edge}`);
    for (const edge of minus(allowed, present)) stale.push(`${LABEL[list]} is gone: ${edge}`);
    // A base ratchet written before a list existed held nothing of it by hand.
    if (base?.[list]) {
      for (const edge of minus(allowed, new Set(base[list]))) {
        loosened.push(`${LABEL[list]} was added to the ratchet: ${edge}`);
      }
    }
  }
  const inCycle = cycleFiles(ratchet.runtimeCycles);
  const nowInCycle = cycleFiles(measured.runtimeCycles);
  for (const file of minus(nowInCycle, inCycle))
    grown.push(`a file is newly in a runtime cycle: ${file}`);
  for (const file of minus(inCycle, nowInCycle))
    stale.push(`a file left its runtime cycle: ${file}`);
  if (largest(measured.runtimeCycles) > largest(ratchet.runtimeCycles)) {
    grown.push(
      `the largest runtime cycle grew from ${largest(ratchet.runtimeCycles)} to ` +
        `${largest(measured.runtimeCycles)} files`,
    );
  }
  if (base) {
    for (const file of minus(inCycle, cycleFiles(base.runtimeCycles))) {
      loosened.push(`a file was added to the ratchet's runtime cycles: ${file}`);
    }
    if (largest(ratchet.runtimeCycles) > largest(base.runtimeCycles)) {
      loosened.push(
        `the ratchet's largest runtime cycle rose from ${largest(base.runtimeCycles)} to ` +
          `${largest(ratchet.runtimeCycles)}`,
      );
    }
  }
  return { grown, stale, loosened, forbidden };
}

/** The measurement as the new ratchet, refused while anything in it is new (AC4). */
export function tighten(measured: Measurement, ratchet: Ratchet): Ratchet {
  // A list the ratchet file does not hold yet is introduced by the measurement,
  // as the first ratchet was. With a base that holds it, `judge` refuses what
  // was added since, so deleting a list to write it again longer is caught.
  const introduced = Object.fromEntries(
    LISTS.filter((list) => ratchet[list] === undefined).map((list) => [list, measured[list]]),
  );
  const { grown, forbidden } = judge(measured, {
    ...ratchet,
    ...introduced,
    kernelToModule: [],
  } as Ratchet);
  if (forbidden.length > 0) {
    throw new Error(
      `deps:check --tighten writes no kernel → module import down: remove it.\n  ${forbidden.join("\n  ")}`,
    );
  }
  if (grown.length > 0) {
    throw new Error(
      `deps:check --tighten only writes a ratchet down, and the tree grew past it:\n  ${grown.join("\n  ")}`,
    );
  }
  return {
    runtimeCycles: measured.runtimeCycles,
    moduleInternals: measured.moduleInternals,
    rootReach: measured.rootReach,
    tableReads: measured.tableReads,
    undeclaredDependencies: measured.undeclaredDependencies,
  };
}
