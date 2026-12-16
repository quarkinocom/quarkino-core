import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  allowlistKey,
  fillPath,
  formatFindings,
  isAllowlisted,
  isMachineAuthenticated,
  isProtected,
  isRegisteredCode,
  listOperations,
  readEnvelope,
  requiredQuery,
  specErrorEnvelopeFindings,
  specInputBoundsFindings,
  specPathParameterBoundFindings,
  requestCanBeRefused,
  specRefusalStatusFindings,
  specSecurityFindings,
  specHollowResponseFindings,
  specDanglingReferenceFindings,
  specEmptyPatchFindings,
  patchBodies,
  referenceCorpus,
  openResponseCorpus,
  specOpenResponseFindings,
  specCredentialPropertyFindings,
  credentialPropertyCorpus,
  refResolvedProperties,
  specResponseSchemaFindings,
  staleAllowlistEntries,
  validateAllowlist,
  type AllowlistEntry,
  type Finding,
  type OperationRef,
  type SweptSpec,
} from "./rules.js";
import { MAX_PATH_PARAM_LENGTH } from "../../../src/models/common.schemas.js";
import { PII_KEYS } from "../../helpers/contract.js";
import { composeFirstParty } from "../../helpers/composition.js";

/**
 * The cross-cutting conformance sweep (M30 T30.2).
 *
 * Every other M30 bundle works one endpoint at a time. This file works on ALL
 * of them at once, asserting the handful of invariants that must hold across
 * the whole surface: a protected endpoint rejects an anonymous caller, every
 * error uses the M25 envelope with a registered code, and no input produces a
 * 500. It is the coverage floor the per-endpoint work builds on, and it stays
 * as a permanent regression net — a new endpoint that forgets its guard fails
 * here on the day it is added, not in whatever month its bundle comes up.
 *
 * Known exceptions live in `docs/endpoints/conformance-allowlist.json`. Each one
 * must say why it exists, and anything recorded as `debt` must name the issue
 * that will remove it — an exception without a reason is just a silenced test.
 */
const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { ALL_ERROR_CODES } = await import("../../../src/i18n/error-codes.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { allFeatures } = await import("../../../src/services/features/registry.js");
const { bustFeatureStatesCache } = await import("../../../src/lib/cache/feature-flags-cache.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

const ALLOWLIST_PATH = join(process.cwd(), "docs", "endpoints", "conformance-allowlist.json");
const BOUNDS_BASELINE_PATH = join(process.cwd(), "docs", "endpoints", "input-bounds-baseline.json");

describe("API conformance sweep", () => {
  let app: FastifyInstance;
  let operations: OperationRef[];
  /** The whole document, kept so a rule can resolve `$ref` through `components`. */
  let swept: SweptSpec;
  let allowlist: AllowlistEntry[];
  let ipCounter = 0;

  /** A fresh source address per request so the sweep never trips a rate limit on itself. */
  const nextIp = (): string => {
    ipCounter += 1;
    return `10.30.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`;
  };

  /** Record a finding unless it is a known, tracked exception. */
  const collect = (findings: Finding[], id: string, rule: string, detail: string): void => {
    if (!isAllowlisted(allowlist, id, rule)) findings.push({ id, rule, detail });
  };

  beforeAll(async () => {
    await resetDatabase();
    // Every optional feature is switched ON for the sweep. `featureGated` runs
    // in `onRequest`, ahead of auth, so a disabled feature 404s before the guard
    // is reached (M23 D3 — a feature that is off reveals nothing). Sweeping with
    // features off would therefore "pass" a route whose guard is missing.
    await prisma.featureFlag.createMany({
      data: allFeatures().map((feature) => ({ key: feature.key, enabled: true })),
      skipDuplicates: true,
    });
    await bustFeatureStatesCache();

    // Every module the core knows, the opt-in ones too (M81 T81.16): a module
    // that is not composed by default still ships its routes, and the sweep
    // that never built them let two through without a declared 400.
    app = await buildApp({ modules: "all" });
    await app.ready();
    swept = app.swagger() as unknown as SweptSpec;
    operations = listOperations(swept);
    allowlist = JSON.parse(readFileSync(ALLOWLIST_PATH, "utf8")) as AllowlistEntry[];
  });

  afterAll(async () => app.close());

  // -------------------------------------------------------------------------
  // The allowlist is itself under test — it is a ratchet, not an escape hatch.
  // -------------------------------------------------------------------------

  it("has an allowlist where every entry is justified and every debt is tracked", () => {
    const problems = validateAllowlist(allowlist);
    expect(problems, `allowlist problems:\n${problems.join("\n")}`).toEqual([]);
  });

  it("has no allowlist entry for an operation that no longer exists", () => {
    const stale = staleAllowlistEntries(
      allowlist,
      operations.map((o) => o.id),
    );
    expect(stale, `stale allowlist entries (remove them):\n${stale.join("\n")}`).toEqual([]);
  });

  it("has no allowlist entry for an operation that has stopped offending (#876)", () => {
    // 🔴 The other half of the ratchet, and the half that was missing. The check
    // above retires an entry whose OPERATION is gone; nothing retired an entry
    // whose operation is still there and no longer breaks the rule. Such an
    // entry is a silenced test with a reason attached — worse than a bare one,
    // because the reason reads as a decision.
    //
    // Only the document rules are recomputed here: they are pure functions of
    // the spec, so an unfiltered run is free. The runtime rules (`unauth`,
    // `forbidden`, `fuzz`, `envelope`) would need the whole sweep issued twice,
    // and they hold no entries today — if one is ever added, this test's
    // coverage assertion below is what will say so.
    const recomputable = new Map<string, Finding[]>([
      ["spec-security", specSecurityFindings(operations)],
      ["spec-error-envelope", specErrorEnvelopeFindings(operations)],
      ["spec-response-schema", specResponseSchemaFindings(operations)],
      ["spec-hollow-response", specHollowResponseFindings(operations, swept)],
      ["spec-open-response", specOpenResponseFindings(operations, swept)],
      ["spec-credential-property", specCredentialPropertyFindings(operations, PII_KEYS, swept)],
      ["spec-refusal-status", specRefusalStatusFindings(operations)],
      ["spec-path-param-bound", specPathParameterBoundFindings(operations, MAX_PATH_PARAM_LENGTH)],
      ["spec-input-bounds", specInputBoundsFindings(operations)],
    ]);

    const unrecomputable = allowlist
      .map((e) => e.rule)
      .filter((rule) => !recomputable.has(rule))
      .filter((rule, index, all) => all.indexOf(rule) === index);
    expect(
      unrecomputable,
      "An allowlist entry for a rule this check cannot recompute can never be retired " +
        "automatically. Either give the rule a pure findings function, or say here why it has " +
        `none:\n  ${unrecomputable.join("\n  ")}`,
    ).toEqual([]);

    const redundant = allowlist
      .filter((entry) => !(recomputable.get(entry.rule) ?? []).some((f) => f.id === entry.id))
      .map((entry) => `  ${allowlistKey(entry.id, entry.rule)} — ${entry.reason.slice(0, 80)}`);
    expect(
      redundant,
      "These operations no longer break the rule they are excused from. Delete the entry — an " +
        `exemption that excuses nothing is a rule with a hole in the shape of its own history:\n${redundant.join("\n")}`,
    ).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // Coverage: no operation may quietly escape the sweep.
  // -------------------------------------------------------------------------

  it("visits every operation the document declares", () => {
    const spec = app.swagger() as unknown as SweptSpec;
    const declared = Object.values(spec.paths).reduce(
      (total, item) =>
        total +
        Object.keys(item).filter((k) => ["get", "post", "put", "patch", "delete"].includes(k))
          .length,
      0,
    );
    expect(operations.length).toBe(declared);
    expect(operations.length).toBeGreaterThan(300);
    console.log(`conformance: swept ${operations.length} operations`);
  });

  // -------------------------------------------------------------------------
  // Auth
  // -------------------------------------------------------------------------

  it("rejects every anonymous caller on a protected operation", async () => {
    const findings: Finding[] = [];

    for (const { id, method, path, op } of operations) {
      if (!isProtected(op) || isMachineAuthenticated(path)) continue;
      const res = await app.inject({
        method: method as "GET",
        url: fillPath(path, op.parameters),
        query: requiredQuery(op.parameters),
        remoteAddress: nextIp(),
      });

      if (res.statusCode === 401) continue;
      collect(
        findings,
        id,
        "unauth",
        `expected 401, got ${res.statusCode}: ${res.body.slice(0, 80)}`,
      );
      // A 400 here is the specific regression BUG-AUTH-01 fixed (#78): schema
      // validation answering an anonymous caller before the guard ever ran. It
      // also leaked `details.fields` for endpoints the caller could not reach.
      if (res.statusCode === 400) {
        const { envelope } = readEnvelope(res.body);
        expect
          .soft(envelope?.details, `${id} leaked validation details to an anonymous caller`)
          .toBeUndefined();
      }
    }
    expect(findings, `anonymous access not rejected:\n${formatFindings(findings)}`).toEqual([]);
  }, 120_000);

  it("declares a security requirement on every non-public operation", () => {
    const findings = specSecurityFindings(operations).filter(
      (f) => !isAllowlisted(allowlist, f.id, f.rule),
    );
    expect(findings, `undeclared security:\n${formatFindings(findings)}`).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // The document contract (#532)
  //
  // These read the OpenAPI document instead of issuing requests, because the
  // defect they hunt lives in the gap between what the document declares and
  // what the handler returns — and Fastify closes that gap silently, in the
  // document's favour, by dropping undeclared fields on the way out.
  // -------------------------------------------------------------------------

  it("declares every error with the shared ErrorResponse envelope", () => {
    const findings = specErrorEnvelopeFindings(operations).filter(
      (f) => !isAllowlisted(allowlist, f.id, f.rule),
    );
    expect(
      findings,
      "A locally re-declared error shape drops every `details` key the copy does not name — " +
        "verified against fast-json-stringify. Use `errorRef`.\n" +
        formatFindings(findings),
    ).toEqual([]);
  });

  it("declares response content for every success code", () => {
    const findings = specResponseSchemaFindings(operations).filter(
      (f) => !isAllowlisted(allowlist, f.id, f.rule),
    );
    expect(
      findings,
      `success codes with no declared content:\n${formatFindings(findings)}`,
    ).toEqual([]);
  });

  it("declares nothing as an object no property can survive (#897, #949)", () => {
    // The rule above cannot tell DOCUMENTED from DOCUMENTED AS NOTHING — they
    // are opposite conditions and only one is intentional. This one can, in all
    // three spellings, at any depth. See `specHollowResponseFindings`.
    const findings = specHollowResponseFindings(operations, swept).filter(
      (f) => !isAllowlisted(allowlist, f.id, f.rule),
    );
    expect(findings, `responses that serialise to nothing:\n${formatFindings(findings)}`).toEqual(
      [],
    );
  });

  it("gives every unfiltered 2xx node its reason, in the document, at any depth (#922, #1096)", () => {
    // 🔴 The floors come FIRST, and there are three because the rule can go
    // blind three ways. Measured 2026-09-21 over the 758-operation document:
    //
    // - 15 728 NODES walked. A walk that stopped descending — the shape of
    //   every `$ref`, `items` or `additionalProperties` branch it follows —
    //   shrinks this long before it empties the findings.
    // - 270 OPEN nodes, every one marked. Both directions of the rule are empty
    //   today, so a green assertion below says nothing about the document on
    //   its own; this says the rule is still SEEING open nodes to judge.
    // - 687 2xx JSON roots — #922's original population, less the six file
    //   downloads #1096 moved off `application/json`.
    //
    // Each floor sits about ten per cent under.
    const corpus = openResponseCorpus(operations, swept);
    expect(
      corpus.nodes,
      "the walk has stopped descending — check `walkResponseNodes`",
    ).toBeGreaterThan(14000);
    expect(corpus.open, "the rule no longer sees open nodes — check `openness`").toBeGreaterThan(
      240,
    );
    expect(
      corpus.roots,
      "the 2xx JSON root population has collapsed — check `jsonSchemaOf`",
    ).toBeGreaterThan(620);

    // 🔴 And the floors above do NOT cover this walk's `$ref` resolution — the
    // sabotage that broke it left every one of them green. The four tree
    // components hold 223 nodes and 13 open ones, out of 15 728 and 270: under
    // the noise of any floor on the total, and exactly where a nested node with
    // no reason would go unjudged. So the share behind a reference is measured
    // on its own, as the credential rule below measures its own (2026-09-21).
    const unresolved = openResponseCorpus(operations);
    expect(
      corpus.nodes - unresolved.nodes,
      "the open-response walk no longer resolves `$ref` — check `walkResponseNodes`",
    ).toBeGreaterThan(200);
    expect(corpus.open - unresolved.open).toBeGreaterThan(10);

    const findings = specOpenResponseFindings(operations, swept).filter(
      (f) => !isAllowlisted(allowlist, f.id, f.rule),
    );
    expect(
      findings,
      "An open node means Fastify filters NOTHING at or under it. Declare the properties, or " +
        "say why it must stay open with `openResponse(reason)` / `openValue(reason)` — reusing " +
        `an \`OPEN_REASON\` where the decision is one that recurs:\n${formatFindings(findings)}`,
    ).toEqual([]);
  });

  it("declares no credential field in any 2xx schema (#815)", () => {
    // 🔴 The corpus floor comes FIRST, for the reason #922's rule states next
    // door and this one needs more: every `expectNoPii` in this repository
    // asserts the body the SCHEMA produced, so if this walk stopped matching,
    // the sweep would go green over nothing AND the per-endpoint scenarios
    // would go on agreeing with it. Two guards, one blind spot. Measured
    // 2026-09-20 over the 755-operation document: 13 026 declared properties.
    expect(
      credentialPropertyCorpus(operations, swept),
      "the declared-property population has collapsed — check `jsonSchemaOf` and the walk",
    ).toBeGreaterThan(11000);

    // 🔴 And the floor above does NOT cover the `$ref` resolver, which is the
    // half the first sabotage of this rule failed to redden. Breaking the
    // resolution moved the total by nothing, because the document inlined
    // every 2xx schema — so this was pinned at ZERO, with the instruction that
    // the day it failed a shared success schema had appeared.
    //
    // #1096 is that day. The four trees — menus and terms, admin and public —
    // are components now, each node's `children` a reference to itself, and a
    // resolver that stopped matching would hide every level below the first
    // from a rule about credential material. Measured 2026-09-21: 158
    // properties reachable ONLY through a `$ref`. The pin becomes a floor.
    expect(
      refResolvedProperties(operations, swept),
      "the `$ref` resolver no longer reaches the shared tree components — check `resolve`",
    ).toBeGreaterThan(140);

    // The same list `expectNoPii` walks a response BODY with. One list, two
    // enforcement points: a key added to it protects the wire and the document
    // in the same commit.
    expect(PII_KEYS.length).toBeGreaterThan(10);

    const findings = specCredentialPropertyFindings(operations, PII_KEYS, swept).filter(
      (f) => !isAllowlisted(allowlist, f.id, f.rule),
    );
    expect(
      findings,
      "A schema that DECLARES credential material will serialise it the moment a mapper " +
        `returns it, and the endpoint's own PII scenarios would stay green:\n${formatFindings(findings)}`,
    ).toEqual([]);
  });

  it("declares no reference the document cannot resolve (#1109)", () => {
    // 🔴 The floor first, for #922's reason: a walk that stopped matching would
    // report nothing and look exactly like a clean document. Measured
    // 2026-09-21 over the 758-operation document: 2 798 references — every
    // error response's `ErrorResponse`, and `fieldComputation` on the field
    // attach body and inside its own recursion. The floor sits ten per cent
    // under.
    expect(
      referenceCorpus(swept),
      "the reference population has collapsed — check `walkReferences`",
    ).toBeGreaterThan(2500);

    // No allowlist: a published reference that names nothing is never by design.
    const findings = specDanglingReferenceFindings(swept);
    expect(
      findings,
      "A client generator resolves every `$ref` eagerly and stops at the first that names " +
        `nothing — and so does every walk in this sweep:\n${formatFindings(findings)}`,
    ).toEqual([]);
  });

  it("refuses an empty PATCH body on every route that takes one (#1058)", () => {
    // 🔴 The floor first, so a predicate that stopped matching cannot leave this
    // green over nothing. Measured 2026-09-21: 87 PATCH operations with a body.
    expect(patchBodies(operations).length, "the PATCH population collapsed").toBeGreaterThan(80);

    // No allowlist: a PATCH that asks for nothing and writes is never by design.
    const findings = specEmptyPatchFindings(operations, swept);
    expect(
      findings,
      "`{}` asks for nothing and was answered with a write that moved `updatedAt`:\n" +
        formatFindings(findings),
    ).toEqual([]);
  });

  it("declares 400 on every request validation can refuse (#876)", () => {
    // Fail-closed and not a ratchet: the population is finite, it is at zero,
    // and a new route that forgets its 400 must fail on the day it is written
    // rather than be counted. An operation that genuinely cannot answer 400 is
    // not in the population at all — see `requestCanBeRefused` — so the
    // allowlist is for a real exception, not for the 169 that cannot be refused.
    // 🔴 The floor first: a predicate that stopped matching would leave this
    // rule green over an empty population, which is the one failure mode a
    // fail-closed guard cannot report about itself. Measured 2026-09-18: 512 of
    // 755 operations can be refused by validation, 678 declare some input at
    // all. The floor sits ten per cent under.
    const refusable = operations.filter((o) => requestCanBeRefused(o.op));
    expect(
      refusable.length,
      "the refusable population has collapsed — check `requestCanBeRefused`",
    ).toBeGreaterThan(450);

    const findings = specRefusalStatusFindings(operations).filter(
      (f) => !isAllowlisted(allowlist, f.id, f.rule),
    );
    expect(
      findings,
      "These operations accept an input that validation can reject, and do not document the " +
        "400 it answers with. Add `400: errorRef` to the route's `response` map — the same " +
        "envelope every other error uses.\n" +
        formatFindings(findings),
    ).toEqual([]);
  });

  it("declares no path bound the router will not let a caller reach (#876)", () => {
    const findings = specPathParameterBoundFindings(operations, MAX_PATH_PARAM_LENGTH).filter(
      (f) => !isAllowlisted(allowlist, f.id, f.rule),
    );
    expect(
      findings,
      "A path parameter's `maxLength` above `maxParamLength` is a limit the caller is told " +
        "about and can never test — the router refuses first, with a 414. Lower the schema or " +
        `raise MAX_PATH_PARAM_LENGTH (and Fastify's option with it).\n${formatFindings(findings)}`,
    ).toEqual([]);
  });

  it("does not add new unbounded request inputs (ratchet)", () => {
    // Hundreds of fields predate this rule, so an allowlist would be unusable
    // and a big-bang fix would be unreviewable. The baseline is a count that may
    // only go DOWN: adding an unbounded field fails here, and every bound added
    // must lower the number, so the debt cannot grow while it is paid off.
    const findings = specInputBoundsFindings(operations);
    const baseline = JSON.parse(readFileSync(BOUNDS_BASELINE_PATH, "utf8")) as {
      total: number;
      byEndpoint: Record<string, number>;
    };

    const byEndpoint: Record<string, number> = {};
    for (const f of findings) byEndpoint[f.id] = (byEndpoint[f.id] ?? 0) + 1;

    const worse = Object.entries(byEndpoint)
      .filter(([id, count]) => count > (baseline.byEndpoint[id] ?? 0))
      .map(([id, count]) => `  ${id}: ${baseline.byEndpoint[id] ?? 0} → ${count}`);

    expect(
      worse,
      "New unbounded request input(s). Give the field a `maxLength` / `maxItems` / `maximum`, " +
        "or if the bound genuinely belongs elsewhere, update the baseline in " +
        "docs/endpoints/input-bounds-baseline.json with a note saying why.\n" +
        worse.join("\n"),
    ).toEqual([]);

    expect(
      findings.length,
      `The unbounded-input count went UP (${baseline.total} → ${findings.length}). ` +
        "The baseline is a ratchet: it may only fall.",
    ).toBeLessThanOrEqual(baseline.total);

    // A baseline that drifts far below the truth stops catching regressions in
    // the endpoints that improved, so paying the debt down must be recorded.
    expect(
      findings.length,
      `The baseline is stale (${baseline.total} recorded, ${findings.length} found). ` +
        "Regenerate it: npm run audit:bounds",
    ).toBe(baseline.total);
  });

  // -------------------------------------------------------------------------
  // The response contract
  // -------------------------------------------------------------------------

  it("answers every error with the standard envelope and a registered code", async () => {
    const findings: Finding[] = [];
    for (const { id, method, path, op } of operations) {
      if (isMachineAuthenticated(path)) continue;
      const res = await app.inject({
        method: method as "GET",
        url: fillPath(path, op.parameters),
        query: requiredQuery(op.parameters),
        remoteAddress: nextIp(),
      });
      if (res.statusCode < 400) continue;

      const { envelope, problem } = readEnvelope(res.body);
      if (!envelope) {
        collect(findings, id, "envelope", `${res.statusCode}: ${problem}`);
        continue;
      }
      if (!isRegisteredCode(envelope.code, ALL_ERROR_CODES)) {
        collect(
          findings,
          id,
          "envelope",
          `${res.statusCode}: code "${envelope.code}" is not in the registry`,
        );
      }
    }
    expect(findings, `non-conforming error responses:\n${formatFindings(findings)}`).toEqual([]);
  }, 120_000);

  it("answers an unknown route with the standard envelope", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/zz-no-such-route",
      remoteAddress: nextIp(),
    });
    expect(res.statusCode).toBe(404);
    const { envelope, problem } = readEnvelope(res.body);
    expect(
      envelope,
      `unknown-route response is not the contract envelope — ${problem}`,
    ).toBeDefined();
    expect(isRegisteredCode(envelope?.code ?? "", ALL_ERROR_CODES)).toBe(true);
  });

  // -------------------------------------------------------------------------
  // Robustness
  // -------------------------------------------------------------------------

  it("never answers malformed input with a 500", async () => {
    const findings: Finding[] = [];
    const payloads: Record<string, unknown>[] = [
      { conformanceUnexpectedProperty: true },
      { id: null, name: 12345, enabled: "not-a-boolean" },
      { name: "x".repeat(10_000) },
    ];

    for (const { id, method, path, op } of operations) {
      if (method === "GET" || isMachineAuthenticated(path)) continue;
      for (const payload of payloads) {
        const res = await app.inject({
          method: method as "POST",
          url: fillPath(path, op.parameters),
          query: requiredQuery(op.parameters),
          payload,
          remoteAddress: nextIp(),
        });
        if (res.statusCode >= 500) {
          collect(
            findings,
            id,
            "fuzz",
            `${res.statusCode} on ${JSON.stringify(payload).slice(0, 50)}`,
          );
          break;
        }
      }
    }
    expect(
      findings,
      `malformed input reached a server error:\n${formatFindings(findings)}`,
    ).toEqual([]);
  }, 180_000);
});

/** Exercised by the unit tests; kept here so the key format has one definition. */
export { allowlistKey };
