import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asBareAdmin, asAdmin } = await import("../../helpers/actors.js");
const { setFeature } = await import("../../helpers/features.js");

/**
 * What an `ADMIN` account with no role reaches under `/admin` (#181, D-011 O2).
 *
 * Accepting an invitation that carries a role will give an account the `ADMIN`
 * flag (K2). The flag is only a door: what is behind it must be decided by a
 * grant. This walks EVERY `/admin` operation of the document the app builds, as
 * an `ADMIN` whose only membership is the root one with no role and who names
 * no organisation, with every feature switched on, each path parameter filled
 * from real rows and keys, and a body built from the operation's own schema, so
 * a route is judged past its validation rather than at it.
 *
 * An answer below 300 is allowed only for the operations listed here, each with
 * the reason it is the actor's own; an entry that stops answering below 300 is
 * stale and fails too. The lists among them must come back empty.
 *
 * The walk found one route that rested on the flag: a sale-rule save by someone
 * who may write no panel still rewrote the row, moving `updatedAt` under every
 * editor's token. It is refused now (`currencies-and-sale-rules.test.ts`).
 */
const OWN: Readonly<Record<string, { why: string; empty?: true }>> = {
  "POST /admin/auth/password-reset": {
    why: "public: the same answer whether or not the address has an account",
  },
  "POST /admin/auth/logout": { why: "ends the caller's own session" },
  "GET /admin/auth/me": { why: "the caller's own account, with `roles: []` and no capability" },
  "GET /admin/me": { why: "the caller's own account" },
  "GET /admin/navigation/": { why: "the menu, filtered to what the caller may open" },
  "PUT /admin/navigation/preferences": { why: "the caller's own menu order" },
  "GET /admin/dashboard/": {
    why: "only the widgets every operator has: their own account's security",
  },
  "GET /admin/dashboard/widgets": { why: "the widgets the caller may place, the same one" },
  "GET /admin/field-metadata/option-sources": {
    why: "the names of the vocabularies a field can draw its options from; no row of any",
  },
  "GET /admin/reports/": { why: "the reports the caller may run", empty: true },
  "GET /admin/report-schedules/": { why: "the caller's own schedules", empty: true },
  "GET /admin/exports/": { why: "the exporters the caller may run", empty: true },
  "GET /admin/exports/jobs": { why: "the caller's own export jobs", empty: true },
  "GET /admin/exports/quota": { why: "the caller's own export quota, all zero" },
  "GET /admin/export-presets/": { why: "the caller's own presets", empty: true },
  "GET /admin/export-schedules/": { why: "the caller's own schedules", empty: true },
  "GET /admin/imports/": { why: "the importers the caller may run", empty: true },
  "GET /admin/i18n/translatable": {
    why: "the kinds of record the caller may translate",
    empty: true,
  },
  "GET /admin/assist/actions": { why: "the assist actions the caller may run", empty: true },
  "GET /admin/content-types/{key}/sale-rules": {
    why: "the form with only the panels the caller may see: none, so no value",
    empty: true,
  },
  "POST /admin/content-types/{key}/sale-rules/preview": {
    why: "computed in memory and filtered to the caller's panels: none, so no value",
    empty: true,
  },
};

/** The parts of a JSON schema the sampler reads. */
interface JsonSchema {
  const?: unknown;
  enum?: unknown[];
  default?: unknown;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  allOf?: JsonSchema[];
  type?: string | string[];
  required?: string[];
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  minItems?: number;
  minimum?: number;
  exclusiveMinimum?: number;
  minLength?: number;
  format?: string;
  title?: string;
}

/** An operation as the generated document has it, with what the walk reads. */
interface Operation {
  requestBody?: { content?: Record<string, { schema?: JsonSchema }> };
}

/** A row of a list the walk takes keys from. */
interface Keyed {
  key?: string;
  action?: string;
}

/** A minimal value a JSON schema accepts: required fields only, first enum, first of a union. */
function sample(schema: JsonSchema | undefined, ids: string[], depth = 0): unknown {
  if (!schema || depth > 6) return undefined;
  if (schema.const !== undefined) return schema.const;
  if (schema.enum) return schema.enum[0];
  if (schema.default !== undefined) return schema.default;
  const alt = schema.anyOf ?? schema.oneOf;
  if (alt) return sample(alt.find((a) => a.type !== "null") ?? alt[0], ids, depth + 1);
  if (schema.allOf) return Object.assign({}, ...schema.allOf.map((a) => sample(a, ids, depth + 1)));
  const type = Array.isArray(schema.type)
    ? schema.type.find((t: string) => t !== "null")
    : schema.type;
  switch (type) {
    case "object": {
      const o: Record<string, unknown> = {};
      for (const k of schema.required ?? [])
        o[k] = sample(schema.properties?.[k] ?? {}, ids, depth + 1);
      return o;
    }
    case "array": {
      const n = Math.max(1, schema.minItems ?? 1);
      return Array.from({ length: n }, () => sample(schema.items ?? {}, ids, depth + 1));
    }
    case "integer":
    case "number":
      return (
        schema.minimum ?? (schema.exclusiveMinimum !== undefined ? schema.exclusiveMinimum + 1 : 1)
      );
    case "boolean":
      return true;
    case "string": {
      if (schema.format === "date-time") return new Date().toISOString();
      if (schema.format === "date") return "2026-01-01";
      if (schema.format === "email") return "probe@x.test";
      if (schema.format === "uri") return "https://example.test/x";
      if (/id$/i.test(schema.title ?? "")) return ids[0];
      const min = schema.minLength ?? 1;
      return "probe".padEnd(min, "x");
    }
    default:
      return ids[0];
  }
}
/** Every array in the body is empty, and every `values` map has no key. */
function holdsNothing(value: unknown): boolean {
  if (Array.isArray(value)) return value.length === 0;
  if (value && typeof value === "object") {
    return Object.entries(value).every(([key, v]) =>
      key === "values" && v && typeof v === "object"
        ? Object.keys(v).length === 0
        : holdsNothing(v),
    );
  }
  return true;
}

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
  await resetDatabase();
});
afterAll(async () => {
  await app?.close();
});

describe("an ADMIN with no role reaches nothing under /admin (#181 O2)", () => {
  it("answers below 300 only where the answer is the caller's own", async () => {
    const actor = await asBareAdmin(app);
    const boss = await asAdmin(app);
    const keysFrom = async (url: string, pick: (b: Record<string, Keyed[]>) => string[]) => {
      const r = await app.inject({ method: "GET", url, headers: { cookie: boss.cookie } });
      return pick(r.json());
    };
    // Switched on as the owner would, so no route hides behind its feature.
    const features = await keysFrom("/admin/features/", (b) =>
      (b.features ?? (b as unknown as Keyed[])).map((x) => x.key!),
    );
    expect(features.length).toBeGreaterThan(20);
    for (const f of features) await setFeature(f, true);
    await prisma.contentType.create({
      data: { key: "probe_type", name: "Probe", kind: "COLLECTION" },
    });
    const other = await prisma.user.create({ data: { email: "roleless-probe-other@x.test" } });

    const reportKeys = await keysFrom("/admin/reports/", (b) => b.reports!.map((x) => x.key!));
    const exportKeys = await keysFrom("/admin/exports/", (b) => b.exporters!.map((x) => x.key!));
    const importKeys = await keysFrom("/admin/imports/", (b) => b.importers!.map((x) => x.key!));
    const actionKeys = await keysFrom("/admin/assist/actions", (b) =>
      b.actions!.map((x) => (x.key ?? x.action)!),
    );
    // A walk with no real key would judge every keyed route at its 404.
    expect(
      Math.min(reportKeys.length, exportKeys.length, importKeys.length, actionKeys.length),
    ).toBeGreaterThan(0);
    const ids = [other.id];
    const CANDIDATES: Record<string, string[]> = {
      targetType: ["user", "order", "entry", "case"],
      ownerType: ["user", "order", "entry"],
      entityType: ["entry", "content_type", "user"],
      resource: ["users", "orders", "entries", "content"],
      key: [
        "probe_type",
        ...reportKeys.slice(0, 4),
        ...exportKeys.slice(0, 4),
        ...importKeys.slice(0, 4),
      ],
      action: actionKeys.slice(0, 3),
    };
    const spec = app.swagger() as unknown as { paths: Record<string, Record<string, Operation>> };
    const reached = new Map<string, string>();
    let operations = 0;
    for (const [path, ops] of Object.entries(spec.paths)) {
      if (!path.startsWith("/admin")) continue;
      const names = [...path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]!);
      let combos: Record<string, string>[] = [{}];
      for (const n of names) {
        combos = combos.flatMap((c) => (CANDIDATES[n] ?? ids).map((v) => ({ ...c, [n]: v })));
      }
      for (const method of ["get", "post", "put", "patch", "delete"]) {
        if (!ops[method]) continue;
        operations++;
        const schema = ops[method]?.requestBody?.content?.["application/json"]?.schema;
        for (const c of combos.slice(0, 40)) {
          const url = path.replace(/\{([^}]+)\}/g, (_, n: string) => c[n]!);
          const res = await app.inject({
            method: method.toUpperCase() as "GET",
            url,
            headers: { cookie: actor.cookie },
            ...(method === "get" || method === "delete"
              ? {}
              : { payload: (sample(schema, ids) as object) ?? {} }),
          });
          if (res.statusCode < 300) {
            reached.set(`${method.toUpperCase()} ${path}`, res.body);
            break;
          }
        }
      }
    }
    expect(operations).toBeGreaterThan(500);

    const unexplained = [...reached.keys()].filter((op) => !(op in OWN));
    expect(
      unexplained,
      "an ADMIN with no role was answered below 300. Either the route rests on the account flag " +
        "(refuse it) or the answer is the caller's own (add it to OWN with the reason)",
    ).toEqual([]);
    const stale = Object.keys(OWN).filter((op) => !reached.has(op));
    expect(stale, "listed in OWN and no longer answered below 300: remove the entry").toEqual([]);
    const holding = Object.entries(OWN)
      .filter(([op, entry]) => entry.empty && !holdsNothing(JSON.parse(reached.get(op) ?? "null")))
      .map(([op]) => op);
    expect(holding, "a list an ADMIN with no role reads must be empty").toEqual([]);
  }, 900_000);
});
