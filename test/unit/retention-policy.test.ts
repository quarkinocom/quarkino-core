import { describe, expect, it } from "vitest";
import { modelsInSchema } from "../../src/services/authz/scoped-tables.js";
import { purgeJobs } from "../../src/services/retention/registry.js";
import {
  retentionPolicy,
  clampWindowDays,
  purgeableByAge,
  purgeableModels,
  retainedModels,
} from "../../src/services/retention/policy.js";
import { SCHEMA_DIR, readSchemaSources } from "../../src/data/models/schema-source.js";
import { composeFirstParty } from "../helpers/composition.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * The policy is only a policy while it covers the schema (M37 T37.5a).
 *
 * `retention.md` states which tables may be purged and which may not, and
 * `policy.ts` is that statement in a form a job can read. Neither is worth
 * anything if a model can be added beside them without an answer — so the
 * corpus is `schema.prisma`, and the classification has to answer to it. Same
 * device as `scoped-tables.test.ts` and `personal-data.test.ts`, for the same
 * reason.
 */

const SCHEMA = SCHEMA_DIR;

describe("retention policy", () => {
  const models = modelsInSchema(SCHEMA);

  it("classifies every model in the schema", () => {
    const missing = models.filter((model) => !(model in retentionPolicy()));
    expect(
      missing,
      `these models have no retention class — add them to src/services/retention/policy.ts ` +
        `(default to retained; purgeable is the explicit choice):\n  ${missing.join("\n  ")}`,
    ).toEqual([]);
  });

  it("has no entry for a model the schema no longer has", () => {
    const known = new Set(models);
    const stale = Object.keys(retentionPolicy()).filter((model) => !known.has(model));
    expect(stale, `stale retention entries (remove them):\n  ${stale.join("\n  ")}`).toEqual([]);
  });

  it("puts every model in exactly one class", () => {
    const purgeable = new Set(purgeableModels());
    const overlap = retainedModels().filter((model) => purgeable.has(model));
    expect(overlap).toEqual([]);
    expect(retainedModels().length + purgeableModels().length).toBe(
      Object.keys(retentionPolicy()).length,
    );
  });

  // ---------------------------------------------------------------------------
  // A purge deletes production rows. Every entry that authorises one has to say
  // why it is safe and for how long — an unexplained window is how a retained
  // table acquires a delete loop.
  // ---------------------------------------------------------------------------

  it("gives every purgeable model a reason and a bounded window", () => {
    for (const model of purgeableModels()) {
      const entry = retentionPolicy()[model]!;
      if (entry.class !== "purgeable") throw new Error("unreachable");
      expect(entry.reason.length, `${model}: a purgeable model needs a reason`).toBeGreaterThan(40);
      if (entry.window.by === "age") {
        expect(entry.window.days, `${model}: window in days`).toBeGreaterThan(0);
      } else {
        expect(entry.window.note.length, `${model}: say what caps it`).toBeGreaterThan(20);
      }
    }
  });

  it("records the existing implicit retentions rather than leaving them undocumented", () => {
    // The four the breakdown names (T37.5a AC5). Each of these already expires
    // something in the running system; before this file, none of them said so
    // anywhere a reader could find.
    for (const model of ["OtpToken", "RefreshToken", "DownloadGrant", "LoginAttempt"]) {
      expect(retentionPolicy()[model]?.class, `${model} should be purgeable`).toBe("purgeable");
    }
  });

  it("keeps the evidence tables retained", () => {
    // The tables whose value IS that nothing removes them. Listed by name so a
    // future reclassification has to argue with a test rather than slip past a
    // review.
    for (const model of [
      "AuditLog",
      "Order",
      "OrderLine",
      "PaymentTransaction",
      "WalletLedgerEntry",
      "Case",
      "NewsletterSubscriber",
    ]) {
      expect(retentionPolicy()[model]?.class, `${model} must never be purgeable`).toBe("retained");
    }
  });

  // ---------------------------------------------------------------------------
  // Floors
  // ---------------------------------------------------------------------------

  it("clamps a configured window up to the model's floor", () => {
    // WebhookEvent's floor is the load-bearing one: purging inside a provider's
    // retry window makes a redelivered payment event look new.
    expect(clampWindowDays("WebhookEvent", 1)).toBe(30);
    expect(clampWindowDays("WebhookEvent", 365)).toBe(365);
    expect(clampWindowDays("LoginAttempt", 0)).toBe(1);
  });

  it("refuses to resolve a window for a model that has none", () => {
    expect(() => clampWindowDays("Order", 30)).toThrow(/no age-based retention window/);
    // Count-bounded is not a window a job may act on either.
    expect(() => clampWindowDays("EntryVersion", 30)).toThrow(/no age-based retention window/);
  });

  it("separates age-bounded models from count-bounded ones", () => {
    const byAge = new Set(purgeableByAge());
    expect(byAge.has("LoginAttempt")).toBe(true);
    // A count cap is applied by the domain on write. A scheduled job must never
    // be able to claim one and start deleting an untouched entry's history.
    expect(byAge.has("EntryVersion")).toBe(false);
    expect(byAge.has("PasswordHistory")).toBe(false);
  });
  // ---------------------------------------------------------------------------
  // M56 T56.2 — the dry-run reads an id off every row it samples
  //
  // `retentionDryRun` selects `{ id: true }` from each job's delegate, and the
  // delegate type is structural over the whole client, so nothing in TypeScript
  // notices a job registered on a model that has no `id`. Twelve models in this
  // schema do not have one. Only the schema is entitled to say which, so the
  // check lives here rather than as a list in the registry.
  // ---------------------------------------------------------------------------

  it("gives every registered purge job a model with a single-field `id` (T56.2)", () => {
    const source = readSchemaSources(SCHEMA);
    const withoutId = purgeJobs()
      .filter((job) => {
        const block = source.match(new RegExp(`^model ${job.model} \\{[\\s\\S]*?^\\}`, "m"));
        return !block || !/^\s*id\s+\S+\s+@id\b/m.test(block[0]);
      })
      .map((job) => `${job.key} → ${job.model}`);

    expect(
      withoutId,
      "these purge jobs target a model with no single-field `id`, so the dry-run's sample " +
        "(`select: { id: true }`) would throw at run time rather than fail here:\n  " +
        withoutId.join("\n  "),
    ).toEqual([]);
  });

  // --- #735: the direction nobody was checking ------------------------------

  /**
   * Purgeable models deleted by something other than a registered job.
   *
   * An entry must name the file and the function that does the deleting, so it
   * is a claim somebody wrote down rather than an absence — the exemption shape
   * `organization-scope-reads.test.ts` uses.
   *
   * It is EMPTY, and that is the outcome of #735 rather than an oversight. Two
   * of the nineteen unpurged models looked like they belonged here;
   * `SitemapShard`'s regeneration removes stale shards but on staleness rather
   * than age, and the policy's own reason describes an age purge as the
   * backstop, so it got a job. `UserNotification` had
   * `purgeUserNotificationsBefore` written for it in M41 and called by nothing,
   * which is not a sweep — it is the same absence with a function name on it.
   */
  const DELETED_ELSEWHERE: Readonly<Record<string, string>> = {};

  it("🔴 gives every age-purgeable model a job, or names what deletes it instead", () => {
    // The check that did not exist, and its absence is why nineteen tables
    // carried a documented, floor-clamped, sometimes operator-configurable
    // retention window that no code enforced. Seventeen had no delete path
    // anywhere outside the generated client — including `OtpToken` and
    // `RefreshToken`, where an unbounded history is a security question rather
    // than a disk-space one.
    //
    // The registry was only ever checked from the job's side: every registered
    // job targets a purgeable model. That direction cannot see a model nobody
    // registered, which is the only direction that matters for a table that
    // grows.
    const jobbed = new Set(purgeJobs().map((job) => job.model));
    const unpurged = purgeableByAge()
      .filter((model) => !jobbed.has(model) && DELETED_ELSEWHERE[model] === undefined)
      .sort();

    expect(
      unpurged,
      "these models declare an age-bounded retention window that NOTHING enforces, so the " +
        "window is documentation and the table grows without bound. Register a job in " +
        "`retention/registry.ts`, or record the sweep that already deletes them in " +
        "DELETED_ELSEWHERE with its file and function:\n  " +
        unpurged.join("\n  "),
    ).toEqual([]);
  });

  it("every exemption names a model that is still unjobbed, and says what deletes it", () => {
    // The ratchet: an exemption cannot outlive the reason for it. Registering a
    // job for an exempted model makes this fail, so the register empties itself
    // rather than accumulating claims nobody rechecked.
    const jobbed = new Set(purgeJobs().map((job) => job.model));
    const byAge = new Set(purgeableByAge());
    for (const [model, sweep] of Object.entries(DELETED_ELSEWHERE)) {
      expect(byAge.has(model), `${model} is not age-purgeable — the exemption is stale`).toBe(true);
      expect(jobbed.has(model), `${model} now has a job — delete the exemption`).toBe(false);
      expect(sweep, `${model} must name the file and function that deletes it`).toMatch(/\.ts.*→/);
    }
  });

  it("the reverse check can fail — it is not a comparison of two empty sets", () => {
    // `purgeableByAge()` is the corpus, and a guard over an empty corpus passes
    // for any implementation. This is the same non-vacuity device the `id`
    // check below uses, applied to the set rather than to the regex.
    expect(purgeableByAge().length).toBeGreaterThan(20);
    const jobbed = new Set(purgeJobs().map((job) => job.model));
    expect(purgeableByAge().filter((m) => !jobbed.has(m))).toEqual([]);
    // And removing any one job would be caught: every job's model is purgeable
    // by age, so each is a member of the set the check runs over.
    for (const job of purgeJobs()) expect(purgeableByAge()).toContain(job.model);
  });

  it("finds no `id` on a model that genuinely has none — the check is not vacuous", () => {
    // The guard above passes for all four registered jobs. That is only
    // evidence if the same test can FAIL, and twelve models in this schema
    // carry no `id` at all — `Setting` is keyed by `key`. Without this, a regex
    // that never matched anything would look exactly like a clean result.
    const source = readSchemaSources(SCHEMA);
    const block = source.match(/^model Setting \{[\s\S]*?^\}/m);
    expect(block).not.toBeNull();
    expect(/^\s*id\s+\S+\s+@id\b/m.test(block![0])).toBe(false);
  });
});
