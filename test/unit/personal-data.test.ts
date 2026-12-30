import { describe, expect, it } from "vitest";
import { modelsInSchema } from "../../src/services/authz/scoped-tables.js";
import {
  personalData,
  modelsToErase,
  modelsToExport,
  personalModels,
  type HoldsPersonalData,
} from "../../src/services/privacy/personal-data.js";
import { SCHEMA_DIR, readSchemaSources } from "../../src/data/models/schema-source.js";
import { composeFirstParty } from "../helpers/composition.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * The map is only a map while it covers the territory (#547 / #548, T547.1a).
 *
 * `personal-data.ts` answers, for every model, whether it holds data about a
 * person and what the two rights do with it. A map maintained by remembering is
 * a map that was true once — and the erasure it replaces is the proof: it was
 * written correctly, and then twenty-eight models and five columns appeared
 * beside it without anybody noticing.
 *
 * So the corpus is `schema.prisma`, parsed here, and the classification has to
 * answer to it.
 */

const SCHEMA = SCHEMA_DIR;

/**
 * A column whose presence says a model is about a person, whatever the map
 * claims.
 *
 * Derived from the schema rather than from the map, which is the entire point:
 * the dangerous mistake is not "classified wrongly", it is "classified as
 * nothing to do with a person" for a table that quietly holds an address. This
 * list is what makes that mistake fail a test.
 */
const PERSON_COLUMNS = new Set([
  "userId",
  "actorId",
  "impersonatorId",
  "authorId",
  "createdById",
  "adminId",
  "adminUserId",
  "ownerId",
  "ownerUserId",
  "reporterId",
  "acceptedByUserId",
  "subscriberId",
  "email",
  "contactEmail",
  "contactName",
  "contactPhone",
  "phone",
  "ipAddress",
  "userAgent",
  "requestIp",
  "usedIp",
  "firstName",
  "lastName",
]);

interface ModelBody {
  name: string;
  columns: string[];
  /** Scalar fields only — a relation field is a link, not a place data sits. */
  scalars: string[];
  /** Columns the schema declares NULLABLE. The erasure can only write NULL to these. */
  nullable: Set<string>;
  /** True when a field's TYPE is `User` — a relation, however the column is named. */
  relatesToUser: boolean;
}

function bodies(): ModelBody[] {
  const source = readSchemaSources(SCHEMA);
  const out: ModelBody[] = [];
  for (const match of source.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
    const body = match[2]!;
    const columns: string[] = [];
    const scalars: string[] = [];
    const nullable = new Set<string>();
    let relatesToUser = false;
    for (const line of body.split("\n")) {
      const field = /^\s{2}(\w+)\s+(\w+)(\?|\[\])?/.exec(line);
      if (!field) continue;
      columns.push(field[1]!);
      if (field[3] === "?") nullable.add(field[1]!);
      // A relation field carries a model's name as its type, or is a list of
      // one. `passwordHistory PasswordHistory[]` is a link to rows elsewhere,
      // not a column that could hold a password.
      const isRelation = field[3] === "[]" || /^[A-Z]/.test(field[2]!);
      if (!isRelation) scalars.push(field[1]!);
      if (field[2] === "User") relatesToUser = true;
    }
    out.push({ name: match[1]!, columns, scalars, nullable, relatesToUser });
  }
  return out;
}

/** Does the SCHEMA say this model touches a person, regardless of the map? */
function looksPersonal(model: ModelBody): boolean {
  return model.relatesToUser || model.columns.some((c) => PERSON_COLUMNS.has(c));
}

describe("every model is classified (#547 T547.1a)", () => {
  const models = modelsInSchema(SCHEMA);
  const parsed = bodies();

  it("reads a real schema, so the rules below are not vacuous", () => {
    expect(models.length).toBeGreaterThan(100);
    expect(models).toContain("User");
    expect(models).toContain("PasswordHistory");
    // The parser must actually see fields, or `looksPersonal` is a rubber stamp.
    expect(parsed.find((m) => m.name === "Address")?.columns).toContain("userId");
    // Both halves of the heuristic must be live: a declared relation…
    expect(parsed.find((m) => m.name === "Address")?.relatesToUser).toBe(true);
    // …and a bare column with no relation at all, which is how `AuditLog`
    // names an actor. Only the column list catches that one.
    expect(parsed.find((m) => m.name === "AuditLog")?.relatesToUser).toBe(false);
    expect(parsed.find((m) => m.name === "AuditLog")?.columns).toContain("actorId");
  });

  it("every model in the schema appears in the map (AC1)", () => {
    const missing = models.filter((m) => !(m in personalData()));
    expect(
      missing,
      "these models are in the schema and not in personalData(). A table that holds nothing " +
        "about a person is a DECISION — the erasure this map replaces was wrong precisely " +
        `because nobody had to make it:\n  ${missing.join("\n  ")}`,
    ).toEqual([]);
  });

  it("nothing is classified that is not in the schema — a stale entry is a hole (AC3)", () => {
    const known = new Set(models);
    const stale = Object.keys(personalData()).filter((m) => !known.has(m));
    expect(stale, `classified but no longer a model:\n  ${stale.join("\n  ")}`).toEqual([]);
  });

  it("classifies each model exactly once", () => {
    expect(Object.keys(personalData())).toHaveLength(models.length);
  });
});

describe("the schema itself decides what counts as personal", () => {
  const parsed = bodies();

  it("no model that touches a person is filed as holding nothing", () => {
    const wrong = parsed
      .filter(looksPersonal)
      .filter((m) => {
        const entry = personalData()[m.name];
        if (entry?.holds !== "none") return false;
        // An override is allowed, and has to argue for itself.
        return (entry.despiteLookingPersonal ?? "").trim().length < 60;
      })
      .map(
        (m) =>
          `${m.name} (${m.columns.filter((c) => PERSON_COLUMNS.has(c)).join(", ") || "a User relation"})`,
      );
    expect(
      wrong,
      "the SCHEMA says these models name or reach a person, and the map says they hold " +
        "nothing about one. One of the two is wrong, and the schema is the one that is " +
        `checked at runtime:\n  ${wrong.join("\n  ")}`,
    ).toEqual([]);
  });

  it("accepts an override only where one is argued, and there is one to check", () => {
    const overridden = Object.entries(personalData()).filter(
      ([, e]) => e.holds === "none" && e.despiteLookingPersonal,
    );
    // Not vacuous: if this ever empties, the branch above stops being exercised
    // and an override could rot into a rubber stamp unnoticed.
    expect(overridden.length).toBeGreaterThan(0);
    for (const [model] of overridden) {
      // And the model really must look personal — an override on a table the
      // schema says nothing about is an argument against nobody.
      const body = bodies().find((m) => m.name === model)!;
      expect(looksPersonal(body), `${model} does not need an override`).toBe(true);
    }
  });

  it("finds enough personal models to be worth checking", () => {
    // If the heuristic ever stops matching, the rule above passes silently.
    expect(parsed.filter(looksPersonal).length).toBeGreaterThan(30);
    expect(personalModels().length).toBeGreaterThan(30);
  });
});

describe("a negative answer carries its reason (AC2)", () => {
  const personal = Object.entries(personalData()).filter(
    (pair): pair is [string, HoldsPersonalData] => pair[1].holds === "personal",
  );

  it("every `export: none` says why the person may not have it", () => {
    const thin = personal
      .filter(([, e]) => e.export === "none")
      .filter(([, e]) => (e.reason ?? "").trim().length < 30)
      .map(([m]) => m);
    expect(thin, `no reason given for withholding:\n  ${thin.join("\n  ")}`).toEqual([]);
  });

  it("every `erase: retain` says why the row survives an erasure", () => {
    const thin = personal
      .filter(([, e]) => e.erase === "retain")
      .filter(([, e]) => (e.reason ?? "").trim().length < 30)
      .map(([m]) => m);
    expect(
      thin,
      "a row that survives an erasure without a stated reason is indistinguishable from one " +
        `nobody thought about:\n  ${thin.join("\n  ")}`,
    ).toEqual([]);
  });

  it("a positive answer does NOT carry a stale reason", () => {
    // Otherwise a model flipped from `retain` to `delete` keeps a reason that
    // now argues for the opposite of what the map says.
    const contradictory = personal
      .filter(([, e]) => e.export !== "none" && e.erase !== "retain")
      .filter(([, e]) => e.reason !== undefined)
      .map(([m]) => m);
    expect(
      contradictory,
      `reason left behind on a model that withholds nothing:\n  ${contradictory.join("\n  ")}`,
    ).toEqual([]);
  });
});

describe("the decisions this map was written to record", () => {
  it("retains the accounting records the owner confirmed, and says so", () => {
    for (const model of ["Order", "PaymentTransaction", "AuditLog", "Wallet"]) {
      const entry = personalData()[model] as HoldsPersonalData;
      expect(entry.holds, model).toBe("personal");
      expect(entry.erase, model).toBe("retain");
    }
    // Named in the reason, so the confirmation is on the record where the
    // decision is, not only in a chat log.
    expect((personalData().Order as HoldsPersonalData).reason).toContain("2026-08-26");
  });

  it("erases every credential and every trace of one", () => {
    for (const model of [
      "PasswordHistory",
      "WebAuthnCredential",
      "RecoveryCode",
      "TrustedDevice",
      "RefreshToken",
      "OtpToken",
      "ExternalIdentity",
    ]) {
      expect((personalData()[model] as HoldsPersonalData).erase, model).toBe("delete");
    }
  });

  it("never exports credential material", () => {
    for (const model of ["PasswordHistory", "RecoveryCode", "OtpToken", "CaseDownloadToken"]) {
      expect((personalData()[model] as HoldsPersonalData).export, model).toBe("none");
    }
  });

  it("scrubs what an enquiry holds, not merely its account link", () => {
    // Detaching alone left the submitter's name, address, phone and every
    // answer they typed sitting in the row. Owner-confirmed 2026-08-26.
    const entry = personalData().FormSubmission as HoldsPersonalData;
    expect(entry.erase).toBe("detach");
    const cleared = [...(entry.columns ?? []), ...Object.keys(entry.replace ?? {})];
    for (const column of ["contactName", "contactEmail", "contactPhone", "valuesJson"]) {
      expect(cleared, column).toContain(column);
    }
    // The two NOT NULL ones cannot be nulled, and pretending otherwise is how a
    // column gets quietly dropped from the list to make an erasure stop throwing.
    expect(entry.replace).toMatchObject({ contactEmail: "@tombstone", valuesJson: "@empty-json" });
  });

  it("retains a case on the ground the owner confirmed, not a provisional one", () => {
    for (const model of ["Case", "CaseDocument"]) {
      const entry = personalData()[model] as HoldsPersonalData;
      expect(entry.erase, model).toBe("retain");
      // No entry ships still saying it is waiting for somebody.
      expect(entry.reason, model).not.toContain("PROVISIONAL");
      expect(entry.reason, model).toContain("2026-08-26");
    }
  });

  it("leaves no PROVISIONAL judgement anywhere in the map", () => {
    const pending = Object.entries(personalData())
      .filter(([, e]) => e.holds === "personal")
      .filter(
        ([, e]) =>
          /PROVISIONAL|OPEN —|TODO/.test((e as HoldsPersonalData).reason ?? "") ||
          /PROVISIONAL|OPEN —|TODO/.test((e as HoldsPersonalData).note ?? ""),
      )
      .map(([m]) => m);
    expect(
      pending,
      "a map that becomes behaviour must not carry an unmade decision — settle it or " +
        `do not ship the entry:\n  ${pending.join("\n  ")}`,
    ).toEqual([]);
  });

  it("erases what #548 found surviving", () => {
    // The whole point of the issue: these are the tables an erasure walked past.
    for (const model of [
      "PublicProfile",
      "UserNotification",
      "SavedView",
      "AdminNavPref",
      "Cart",
    ]) {
      expect((personalData()[model] as HoldsPersonalData).erase, model).toBe("delete");
    }
  });

  it("names every column on the account that must not survive", () => {
    const user = personalData().User as HoldsPersonalData;
    expect(user.erase).toBe("scrub");
    // NOT NULL, so replaced rather than nulled.
    expect(user.replace).toMatchObject({ email: "@tombstone", marketingConsent: false });
    // The five M34 added, which fell outside the hand-written list and are the
    // regression #548 exists for.
    for (const column of [
      "pendingEmail",
      "pendingEmailTokenHash",
      "pendingEmailExpiresAt",
      "username",
      "preferences",
    ]) {
      expect(user.columns, column).toContain(column);
    }
  });

  it("keeps every personal column of `users` in the list, derived from the schema", () => {
    const user = bodies().find((m) => m.name === "User")!;
    const scrubbed = new Set(
      user.columns.filter((c) => (personalData().User as HoldsPersonalData).columns?.includes(c)),
    );
    // Anything on the account that names, reaches or authenticates the person
    // has to be in the scrub list. Structural columns (ids, timestamps, role)
    // are not personal and are deliberately absent.
    const shouldBe = user.scalars.filter(
      (c) =>
        PERSON_COLUMNS.has(c) || /^(username|preferences|pendingEmail|password|twoFactor)/.test(c),
    );
    const missed = shouldBe.filter((c) => !scrubbed.has(c));
    expect(
      missed,
      "these columns of `users` name or authenticate the person and are not in the scrub " +
        `list — exactly how \`pending_email\` survived an erasure:\n  ${missed.join("\n  ")}`,
    ).toEqual([]);
  });
});

describe("a row can be reached from the person three ways", () => {
  it("reaches the rows that have no account link at all, by address", () => {
    for (const model of ["OtpToken", "NewsletterSubscriber", "DownloadGrant"]) {
      expect((personalData()[model] as HoldsPersonalData).link.by, model).toBe("email");
    }
  });

  it("every `parent` link names the relation field a query would need", () => {
    const source = readSchemaSources(SCHEMA);
    const missing: string[] = [];
    for (const [model, entry] of Object.entries(personalData())) {
      if (entry.holds !== "personal" || entry.link.by !== "parent") continue;
      const through = entry.link.through;
      if (!through) {
        missing.push(`${model} (no \`through\`)`);
        continue;
      }
      // The field must exist on the model, with the parent as its TYPE — a
      // name that no longer matches the schema is a query that throws at
      // erasure time, which is the worst possible moment to find out.
      const body = /^model\s+MODEL\s*\{([\s\S]*?)^\}/m.source.replace("MODEL", model);
      const found = new RegExp(body, "m").exec(source);
      const declares = new RegExp(`^\\s{2}${through}\\s+${entry.link.via}\\??\\s`, "m").test(
        found?.[1] ?? "",
      );
      if (!declares) missing.push(`${model}.${through} is not a ${entry.link.via} relation`);
    }
    expect(missing, `parent links a query could not follow:\n  ${missing.join("\n  ")}`).toEqual(
      [],
    );
  });

  it("every `parent` link names a model that exists and is itself personal", () => {
    const broken: string[] = [];
    for (const [model, entry] of Object.entries(personalData())) {
      if (entry.holds !== "personal" || entry.link.by !== "parent") continue;
      const parent = personalData()[entry.link.via];
      if (!parent || parent.holds !== "personal") broken.push(`${model} → ${entry.link.via}`);
    }
    expect(
      broken,
      `a parent link that leads nowhere personal cannot reach a person:\n  ${broken.join("\n  ")}`,
    ).toEqual([]);
  });

  it("no parent chain loops", () => {
    for (const [model, entry] of Object.entries(personalData())) {
      if (entry.holds !== "personal") continue;
      const seen = new Set([model]);
      let current = entry;
      while (current.link.by === "parent") {
        const next = personalData()[current.link.via];
        expect(seen.has(current.link.via), `${model} loops at ${current.link.via}`).toBe(false);
        seen.add(current.link.via);
        if (!next || next.holds !== "personal") break;
        current = next;
      }
    }
  });
});

/**
 * Every `link` resolves against the schema — `retain` included (#572).
 *
 * ## The gap this closes
 *
 * A model classified `erase: "retain"` is never queried by the erasure, so its
 * `link` — the declaration of how a row is reached from the person — is never
 * executed, and **cannot be wrong in a way anything notices**. It is unverified
 * by construction rather than by oversight.
 *
 * `LegalDocument` proved it. It declared `link: { by: "column", via: "orderId" }`,
 * which reads as "reached through the order" and actually builds
 * `{ orderId: <the person's id> }`. It matched nothing, and nothing noticed,
 * because `retain` meant the map was never queried for that model. It surfaced
 * only when M40's deferred erasure began querying retained models for an
 * unrelated purpose.
 *
 * ## Why the neighbouring guards cannot see it
 *
 * The M47 guard below enumerates the columns the erasure would write NULL to and
 * asserts each is nullable; the M41 one asserts a non-column `detach` names its
 * own columns. Both reason about what gets WRITTEN, and a `retain` entry writes
 * nothing. The defect is in a declaration that is never evaluated.
 *
 * ## The rule, and the half that does the work
 *
 * A `column` link must name a real column ON THAT MODEL — and that column must
 * actually reach a PERSON. The first half is shallow and `orderId` passes it:
 * it is a real column. The second half is the one that catches it.
 *
 * "Reaches a person" is answered from the schema rather than by a list:
 *
 *   - the column carries a FOREIGN KEY → its target model must be `User`.
 *     `LegalDocument.orderId` has `@relation(fields: [orderId])` onto `Order`,
 *     and fails precisely here;
 *   - the column carries NO foreign key → its NAME must be person-shaped.
 *     This codebase deliberately stores `actorId`, `createdById` and the rest
 *     without a relation, so the audit trail survives the person's deletion —
 *     an FK requirement would reject the whole audit surface.
 *
 * The name vocabulary fails closed: a person column shaped unlike any of these
 * is a failure until somebody adds it, which is the point. Ten of the current
 * entries depend on that branch, so it is not decoration.
 */
describe("every `link` resolves against the schema, `retain` included (#572)", () => {
  const models = new Map(bodies().map((m) => [m.name, m]));

  /** `column → the model its foreign key points at`, per model. */
  function foreignKeys(): Map<string, Map<string, string>> {
    const source = readSchemaSources(SCHEMA);
    const out = new Map<string, Map<string, string>>();
    for (const match of source.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
      const perColumn = new Map<string, string>();
      for (const line of match[2]!.split("\n")) {
        const field = /^\s{2}(\w+)\s+(\w+)/.exec(line);
        const relation = /@relation\([^)]*fields:\s*\[([^\]]+)\]/.exec(line);
        if (!field || !relation) continue;
        for (const column of relation[1]!.split(",")) perColumn.set(column.trim(), field[2]!);
      }
      out.set(match[1]!, perColumn);
    }
    return out;
  }

  /**
   * Columns that name a person without a relation to `User`. Deliberate: an
   * audit row must outlive the account it names, so these carry no foreign key.
   */
  //
  // `Subject…Id` joined the set in M64 T64.3: `SupportVisitRead.subjectUserId`
  // names the person whose account a support visit was in, and "subject" is the
  // word this whole area already uses for the data subject — `PendingErasure`
  // and `buildExportBundle` both. It carries no foreign key for the reason the
  // rest of this list does not: the record of a look must outlive the account
  // it looked at.
  const PERSON_NAMED =
    /^(user|actor|admin|owner|author|impersonator|customer|recipient|acceptor|subject)Id$|(By|Subject)(User)?Id$|email|addressHash/i;

  /**
   * Every column a `column`/`email` link names, `retain` and all, tagged with
   * the ROLE it plays. `via` and `and` are checked differently: an `email`
   * link's `via` is an address, while its `and` is a second column naming a
   * person — `StockWaitlistEntry` reaches somebody by address OR by account,
   * and only one of those two columns holds an address.
   */
  function columnLinks(): {
    model: string;
    via: string;
    by: string;
    erase: string;
    role: "via" | "and";
  }[] {
    const out: {
      model: string;
      via: string;
      by: string;
      erase: string;
      role: "via" | "and";
    }[] = [];
    for (const [model, entry] of Object.entries(personalData())) {
      if (entry.holds !== "personal") continue;
      if (entry.link.by !== "column" && entry.link.by !== "email") continue;
      const { by, via, and } = entry.link;
      out.push({ model, via, by, erase: entry.erase, role: "via" });
      if (and) out.push({ model, via: and, by, erase: entry.erase, role: "and" });
    }
    return out;
  }

  it("every `column` and `email` link names a real column on that model", () => {
    const missing = columnLinks()
      .filter(({ model, via }) => !models.get(model)?.columns.includes(via))
      .map(({ model, via, by, erase }) => `${model}.${via} (by: "${by}", erase: "${erase}")`);

    expect(
      missing,
      `these links name a column the schema does not have — the query they ` +
        `describe would match nothing:\n${missing.join("\n")}`,
    ).toEqual([]);
  });

  it("every `column` link names a column that actually reaches a person", () => {
    const fks = foreignKeys();
    const wrong: string[] = [];

    for (const { model, via, by, erase, role } of columnLinks()) {
      // A `column` link's `via`, and EVERY `and` — including an `email` link's,
      // which names an account alongside the address.
      if (by !== "column" && role !== "and") continue;
      // The person's own row.
      if (model === "User" && via === "id") continue;
      if (!models.get(model)?.columns.includes(via)) continue; // named by the check above

      const target = fks.get(model)?.get(via);
      if (target !== undefined && target !== "User") {
        wrong.push(
          `${model}.${via} (erase: "${erase}") — its foreign key points at ${target}, ` +
            `not a person, so the erasure would filter by ${target}'s id`,
        );
      } else if (target === undefined && !PERSON_NAMED.test(via)) {
        wrong.push(
          `${model}.${via} (erase: "${erase}") — no foreign key and not a person-shaped ` +
            `name, so nothing says this column holds a person's id`,
        );
      }
    }

    expect(
      wrong,
      `these \`column\` links name a real column that does not reach a person — ` +
        `the LegalDocument shape:\n${wrong.join("\n")}`,
    ).toEqual([]);
  });

  /**
   * What an `email` link's `via` may name. Wider than "email" because the
   * destination column is not always called one: `NotificationDelivery.recipient`
   * holds "email address, phone number, user id, ..." depending on the channel.
   * Still a closed vocabulary — an `email` link onto `userId` fails, which is
   * the confusion worth catching.
   */
  const ADDRESS_NAMED = /email|recipient|address|phone/i;

  it("every `email` link names a column that holds an address", () => {
    const wrong = columnLinks()
      .filter(({ by, via, role }) => by === "email" && role === "via" && !ADDRESS_NAMED.test(via))
      .map(({ model, via }) => `${model}.${via} is an \`email\` link on a non-address column`);
    expect(wrong, wrong.join("\n")).toEqual([]);
  });

  it("checks the `retain` entries, which is the whole point", () => {
    // A green assertion over an empty list is the failure mode of every derived
    // check, and this one would be satisfied by a parser that silently found
    // nothing. The `retain` count is asserted separately because those are the
    // entries no other guard reaches.
    const links = columnLinks();
    expect(links.length, "no column links were found at all").toBeGreaterThan(30);
    expect(
      links.filter((l) => l.erase === "retain").length,
      "no `retain` entry is being checked — the class this exists for",
    ).toBeGreaterThan(3);
  });
});

/**
 * The erasure can only write NULL where the schema allows one (#548, M40).
 *
 * ## The failure this exists to make impossible
 *
 * M40 classified `Claim.email` — a NOT NULL column — under `columns`, which the
 * erasure nulls. The update threw, the surrounding transaction rolled back, and
 * a person who had ever filed a return therefore had **NONE** of their data
 * erased. Not that one column: all of it. One classification line, and a legal
 * obligation silently unmet.
 *
 * It passed every per-task test in the lane that wrote it, because the shape of
 * the mistake is a disagreement between two files that no single feature test
 * reads together — the map says "null this" and the schema says "you may not".
 *
 * ## Why this is derived rather than listed
 *
 * The same reason the rest of this file is: a list of known-bad columns is a
 * list that was true once. This asks the erasure which columns it would
 * actually write NULL to — `columns` under `scrub` and `detach`, plus the LINK
 * column under `detach`, which is the half easiest to forget because it is not
 * written down anywhere as a column — and asks the schema whether each one may
 * be null.
 *
 * `M47.AbuseCounter` is the case that motivated writing it down. Its
 * `addressHash` is NOT NULL and IS its declared `link.via`, and it is safe only
 * because its disposition is `retain`. Nothing else would stop somebody
 * flipping that one word to `detach` — least of all a comment, because the
 * person making that change is reading the classification and not the schema.
 */
describe("the erasure never nulls a column the schema forbids (M40)", () => {
  const models = new Map(bodies().map((m) => [m.name, m]));

  /** Every (model, column, why) the erasure would actually write NULL to. */
  function nulledColumns(): { model: string; column: string; because: string }[] {
    const out: { model: string; column: string; because: string }[] = [];
    for (const [model, entry] of Object.entries(personalData())) {
      if (entry.holds !== "personal") continue;
      const personal = entry as HoldsPersonalData;
      // `columns` is nulled by both dispositions that rewrite a row.
      if (personal.erase === "scrub" || personal.erase === "detach") {
        for (const column of personal.columns ?? []) {
          out.push({
            model,
            column,
            because: `listed in \`columns\` under \`erase: "${personal.erase}"\``,
          });
        }
      }
      // …and a detach ALSO nulls the link itself. That is what makes it a
      // detach, and it is the half not written down as a column anywhere.
      if (personal.erase === "detach" && personal.link.by === "column") {
        out.push({
          model,
          column: personal.link.via,
          because: 'the `link.via` of an `erase: "detach"`',
        });
      }
    }
    return out;
  }

  it("finds columns to check, so the rules below are not vacuous", () => {
    // A green assertion over an empty list is the failure mode of every derived
    // check, and this one would be satisfied by a parser that found nothing.
    expect(nulledColumns().length).toBeGreaterThan(5);
    expect(models.size).toBeGreaterThan(100);
  });

  it("never nulls a NOT NULL column — the whole erasure would roll back", () => {
    const offenders = nulledColumns()
      .filter(({ model, column }) => {
        const body = models.get(model);
        // A column the schema does not have at all is caught by the next test.
        return body?.columns.includes(column) && !body.nullable.has(column);
      })
      .map(({ model, column, because }) => `  ${model}.${column} is NOT NULL and is ${because}`);

    expect(
      offenders,
      "These columns are NOT NULL in the schema and the erasure would write NULL to them. " +
        "The write throws, the transaction rolls back, and the person has NONE of their data " +
        "erased — not merely this column. Use `replace` to give the column a tombstone value, " +
        "or make the column nullable:\n" +
        offenders.join("\n"),
    ).toEqual([]);
  });

  it("never names a column the model does not have — a silent no-op", () => {
    // A renamed or misspelled column is nulled by nobody and reported by
    // nothing: the erasure succeeds, and the data it was supposed to remove is
    // still there.
    const strays = nulledColumns()
      .filter(({ model, column }) => {
        const body = models.get(model);
        return body !== undefined && !body.columns.includes(column);
      })
      .map(({ model, column, because }) => `  ${model}.${column}, ${because}`);

    expect(
      strays,
      "These columns are classified for nulling and do not exist on the model. Nothing writes " +
        "them, nothing fails, and the data they were meant to remove survives:\n" +
        strays.join("\n"),
    ).toEqual([]);
  });

  it("is not fooled by a NOT NULL column that is merely RETAINED", () => {
    // The distinction the rule turns on, pinned so a future simplification
    // cannot quietly widen it: `AbuseCounter.addressHash` is NOT NULL and is a
    // `link.via`, and it is fine because nothing writes to a retained row.
    const abuse = personalData().AbuseCounter;
    expect(abuse?.holds).toBe("personal");
    expect((abuse as HoldsPersonalData).erase).toBe("retain");
    expect((abuse as HoldsPersonalData).link).toEqual({ by: "column", via: "addressHash" });
    expect(models.get("AbuseCounter")!.nullable.has("addressHash")).toBe(false);
    // …and it is therefore absent from the set the rule above polices.
    expect(nulledColumns().some((c) => c.model === "AbuseCounter")).toBe(false);
  });
});

describe("the selectors the two features will read", () => {
  it("hands the erasure a non-empty list per disposition", () => {
    expect(modelsToErase("delete").length).toBeGreaterThan(15);
    expect(modelsToErase("retain").length).toBeGreaterThan(5);
    expect(modelsToErase("detach").length).toBeGreaterThan(2);
    expect(modelsToErase("scrub").map(([m]) => m)).toEqual(["User"]);
  });

  it("hands the export a non-empty list per disposition", () => {
    expect(modelsToExport("full").length).toBeGreaterThan(15);
    expect(modelsToExport("summary").length).toBeGreaterThan(3);
    expect(modelsToExport("none").length).toBeGreaterThan(3);
  });

  it("agrees with itself — every personal model appears in exactly one of each", () => {
    const byErase = ["delete", "detach", "scrub", "retain"] as const;
    const byExport = ["full", "summary", "none"] as const;
    expect(byErase.flatMap((d) => modelsToErase(d)).length).toBe(personalModels().length);
    expect(byExport.flatMap((d) => modelsToExport(d)).length).toBe(personalModels().length);
  });
});

describe("a detach really detaches (M41)", () => {
  /**
   * `erasureDataFor` drops the link column itself ONLY when the link IS a
   * column — `link.via` names a MODEL for `by: "parent"` and an address column
   * for `by: "email"`, and nulling either would be wrong.
   *
   * So a detach whose link is not a column has to name its own columns, or the
   * erasure replaces some fields and leaves the row still pointing at the
   * person: a detach that detaches nothing, and reports success.
   *
   * `NotificationDelivery` was the first `by: "email"` + `detach` pair in this
   * map and it shipped with exactly that bug for an afternoon. This is that bug
   * generalised, so the next one fails here rather than in production.
   */
  it("every non-column detach names a column that reaches the person", () => {
    const offenders = Object.entries(personalData())
      .filter(
        (pair): pair is [string, HoldsPersonalData] =>
          pair[1].holds === "personal" && pair[1].erase === "detach",
      )
      // A `by: "parent"` detach is fine with no columns of its own: detaching
      // the PARENT is what breaks the link.
      .filter(([, entry]) => entry.link.by === "email")
      .filter(([, entry]) => (entry.columns ?? []).length === 0)
      .map(([model]) => model);

    expect(
      offenders,
      "these DETACH on an address rather than a column, so `erasureDataFor` nulls nothing for " +
        "them. Name the account column in `columns` (it must be nullable — a NOT NULL column " +
        "there rolls the whole erasure back) or the row survives still naming the person:\n  " +
        offenders.join("\n  "),
    ).toEqual([]);
  });
});
