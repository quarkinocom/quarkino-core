import { describe, expect, it } from "vitest";
import {
  isCatalogueFile,
  readSource,
  sourceFiles,
  withoutComments,
} from "./org-scope-predicates.js";
import { readSchemaSources } from "../../../src/data/models/schema-source.js";
import {
  collisionAnswersOutsideTheProject,
  PROJECT_ENTRIES_FILE,
  projectGuardEntries,
  type CollisionRow,
} from "../../helpers/project-entries.js";

/**
 * One collision, one answer: what a write says when a key is already taken
 * (#954, #977).
 *
 * ## Why a census rather than two fixes
 *
 * The two issues report the same failure from two directions. #954: renaming a
 * field set onto an existing key answers **500**, because `createFieldSetForAdmin`
 * translates the unique violation and `updateFieldSetForAdmin` never did — one
 * collision, one index, two code paths, and only one of them had been thought
 * about. #977: a duplicate layout-template key answers **400** where the sibling
 * content-type create answers **409**, and the route declared no 409 at all, so
 * the generated document said the collision could not happen.
 *
 * #977's own text asks for exactly this: _"Worth checking the other
 * pre-check-then-refuse key collisions at the same time rather than one at a
 * time … I have not measured which class each throws."_ The measurement is the
 * deliverable. It found **four** surfaces answering a collision with a 500 and
 * **two** answering with a 400, where the issues between them named two.
 *
 * ## The population is derived, and from the schema
 *
 * Not from the services — a service that forgot to handle a collision is
 * invisible to a census of collision handlers, which is the exact shape of
 * #954. The population is every **unique constraint in `prisma/schema/`
 * that includes a key-like column**: `key`, `slug`, `code`, `name`, `handle`,
 * `email`, `username`. That is the set of writes a caller can lose at by
 * supplying a value somebody else already holds.
 *
 * Every one of them carries a row in {@link ANSWERS_ON_COLLISION} saying what
 * it answers and where that is decided. Both directions: a constraint with no
 * row fails, and a row naming a constraint the schema no longer has fails too —
 * a stale row is how a census keeps passing after the thing it measured moved.
 *
 * ## Bound, stated before the rows are read as a result
 *
 * A row's `decidedIn` is checked to be a real file that throws a
 * `ConflictError`; it is **not** proof that this particular collision reaches
 * that throw. That is what the endpoint tests are for, and they exist for the
 * two the issues name. What this rule guarantees is that nobody adds a
 * unique-keyed model without stating the answer, and that no row claims a 409
 * from a file that cannot produce one.
 */

const KEY_LIKE = /^(key|slug|code|name|handle|email|username)$/i;

/**
 * Every unique constraint on a key-like column, as `Model[col]` / `Model[a+b]`.
 *
 * 🔴 Comments are stripped before the scan. A doc comment recording that a
 * constraint USED to be `@@unique([groupId, key])` is prose about history, and
 * the matcher below cannot tell it from a declaration — W7.20 wrote exactly
 * that comment onto `SpecKey` and this rule reported the retired constraint as
 * an unanswered one. A census that counts its own documentation is measuring
 * the file, not the schema.
 */
function uniqueKeyConstraints(): string[] {
  const schema = readSchemaSources().replace(/^\s*\/\/.*$/gm, "");
  const out: string[] = [];
  for (const [, model, body] of schema.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
    for (const line of body!.split("\n")) {
      const field = line.match(/^\s*(\w+)\s+\S+.*@unique/);
      if (field && !line.includes("@@unique") && KEY_LIKE.test(field[1]!)) {
        out.push(`${model}[${field[1]}]`);
      }
    }
    for (const composite of body!.matchAll(/@@unique\(\s*\[([^\]]+)\]/g)) {
      const columns = composite[1]!.split(",").map((column) => column.trim());
      if (columns.some((column) => KEY_LIKE.test(column))) {
        out.push(`${model}[${columns.join("+")}]`);
      }
    }
  }
  return out;
}

type Row = CollisionRow;

const S = "src/services/";

/**
 * 🔴 `answers: "409"` is the only value that needs no `why`. Everything else is
 * a claim that a caller supplying a taken key is NOT refused, and that is a
 * design decision somebody has to have made — an upsert, a race the writer
 * resolves in the caller's favour, or a table nothing writes at runtime.
 */
const CORE_ANSWERS: Record<string, Row> = {
  "HelpdeskWidget[key]": {
    answers: "race-resolved",
    decidedIn: `${S}helpdesk/chat/widget-admin.service.ts`,
    why:
      "the key is minted by the server (#183 D2), 144 random bits, and never supplied by a " +
      "caller, so no caller can ask for a taken one. `createWidget` mints another and retries, " +
      "up to three times, on a violation of `helpdesk_widgets_key_key`; no statement fails.",
  },
  "StorageWrite[location+key]": {
    answers: "upsert",
    why:
      "`journalWrite` upserts under the pair's advisory lock: a second write of one key renews " +
      "its entry rather than adding one; no caller supplies the key (#178)",
  },
  "StorageMigrationItem[migrationId+tableName+rowId+key]": {
    answers: "upsert",
    why:
      "`recordMigrationItem` upserts: one object of one row has one manifest line per migration, " +
      "and a later pass that takes the row again rewrites it with what that pass found; no caller " +
      "supplies the key",
  },
  "StorageLocation[name]": {
    answers: "409",
    decidedIn: `${S}storage/storage-admin.service.ts`,
  },
  "AutomationProvider[key]": {
    answers: "409",
    decidedIn: `${S}automation/provider-config.service.ts`,
  },
  "Campaign[key]": { answers: "409", decidedIn: `${S}commerce/campaign-admin.service.ts` },
  "ClaimReason[key]": {
    answers: "no-writer",
    why: "the claim workflow's vocabulary is seeded by migration; no service writes the table",
  },
  "ClaimState[key]": { answers: "no-writer", why: "seeded by migration, as `ClaimReason` is" },
  "ClaimTransition[key]": { answers: "no-writer", why: "seeded by migration, as `ClaimReason` is" },
  "Collection[organizationId+key]": {
    answers: "409",
    decidedIn: `${S}content/collection-admin.service.ts`,
  },
  "ContentFieldDefinition[key]": {
    answers: "409",
    decidedIn: `${S}content/content-field-admin.service.ts`,
  },
  "ContentType[key]": { answers: "409", decidedIn: `${S}content/content-type-admin.service.ts` },
  "Coupon[code]": { answers: "409", decidedIn: `${S}coupon/coupon-admin.service.ts` },
  "CustomerGroup[key]": {
    answers: "409",
    decidedIn: `${S}commerce/customer-group-admin.service.ts`,
  },
  "Division[parentId+level+name]": {
    answers: "409",
    decidedIn: `${S}geo/division-admin.service.ts`,
  },
  "Entry[contentTypeId+locale+slug]": {
    answers: "409",
    decidedIn: `${S}content/entry-admin.service.ts`,
  },
  "ExportColumnPreset[ownerId+exporterKey+name]": {
    answers: "409",
    decidedIn: `${S}export/presets.ts`,
  },
  "FieldSet[key]": { answers: "409", decidedIn: `${S}content/field-set.service.ts` },
  "Form[slug]": { answers: "409", decidedIn: `${S}form/form-admin.service.ts` },
  "FormFieldDefinition[key]": { answers: "409", decidedIn: `${S}form/form-admin.service.ts` },
  "IdempotencyRecord[userId+key]": {
    answers: "race-resolved",
    why:
      "the collision IS the mechanism (M80 T80.8): the insert uses `skipDuplicates`, and the request " +
      "that loses reads the row that won. It is answered that row's stored response, 422 " +
      "`idempotency.key_reused` for a different request, or 409 `idempotency.in_progress`, by " +
      "`src/plugins/idempotency.plugin.ts`; no statement fails.",
  },
  "IdempotencyRecord[clientId+key]": {
    answers: "race-resolved",
    why:
      "a service client's record (M81 T81.13), and the same mechanism as a person's above: the " +
      "insert uses `skipDuplicates` under the client's own index, and the request that loses " +
      "reads the row that won and is answered from it by `src/plugins/idempotency.plugin.ts`; no " +
      "statement fails.",
  },
  "IdempotencyRecord[guestKeyHash+key]": {
    answers: "race-resolved",
    why:
      "a guest's record on the checkout, named by the hash of the cart token, and the same " +
      "mechanism as a person's above: the insert uses `skipDuplicates` under the guest's own " +
      "index, and the request that loses reads the row that won and is answered from it by " +
      "`src/plugins/idempotency.plugin.ts`; no statement fails.",
  },
  "Label[key]": { answers: "409", decidedIn: `${S}labels/label.service.ts` },
  "LayoutTemplate[key]": {
    answers: "409",
    decidedIn: `${S}content/layout/layout-template.service.ts`,
  },
  "GiftPackagingOption[organizationId+key]": {
    answers: "409",
    decidedIn: `${S}cart/gift-packaging.service.ts`,
  },
  "MembershipPlan[organizationId+key]": {
    answers: "409",
    decidedIn: `${S}membership/plan.service.ts`,
  },
  "MembershipPlanCategory[organizationId+key]": {
    answers: "409",
    decidedIn: `${S}membership/plan.service.ts`,
  },
  "Menu[slug]": { answers: "409", decidedIn: `${S}menu/menu-admin.service.ts` },
  "MessageOverride[organizationId+locale+key]": {
    answers: "race-resolved",
    why:
      "a PUT sets or replaces (#20 D14): two first writes of one key race, and the insert that " +
      "loses at the index is run again once by `saveInstanceMessageOverride`, finds the winner's " +
      "row and replaces it; both answer 200 and one row stays. Pinned by messages-write S10.",
  },
  "NewsletterSubscriber[email]": {
    answers: "upsert",
    why:
      "deliberately idempotent and deliberately not a refusal: an endpoint that says " +
      "'already subscribed' is an oracle for whether an address is on the list, so re-subscribing " +
      "answers the same thing a first subscription does",
  },
  "NotificationChannel[name]": {
    answers: "409",
    decidedIn: `${S}notifications/channel-admin.service.ts`,
  },
  "NumberingSeries[key]": { answers: "409", decidedIn: `${S}numbering/numbering.service.ts` },
  "OrderState[key]": {
    answers: "upsert",
    why: "`saveOrderState` is save-semantics: a key that exists is edited, which is what the workflow editor sends",
  },
  "OrderTransition[key]": { answers: "upsert", why: "`saveOrderTransition`, as `OrderState` is" },
  "Organization[key]": {
    answers: "409",
    decidedIn: `${S}organization/organization-admin.service.ts`,
  },
  "PaymentMethod[key]": { answers: "409", decidedIn: `${S}payments/payment-method.service.ts` },
  "PriceList[key]": { answers: "409", decidedIn: `${S}commerce/customer-group-admin.service.ts` },
  "ProfileFieldDefinition[key]": {
    answers: "409",
    decidedIn: `${S}user/profile-fields/definitions.service.ts`,
  },
  "PublicProfile[handle]": { answers: "409", decidedIn: `${S}ugc/ugc-profile.service.ts` },
  "Role[key]": { answers: "409", decidedIn: `${S}authz/role-admin.service.ts` },
  "SavedSearch[userId+name]": { answers: "409", decidedIn: `${S}content/saved-search.service.ts` },
  "SavedView[ownerId+resource+name]": {
    answers: "409",
    decidedIn: `${S}admin/saved-view.service.ts`,
  },
  // M81 T81.13: the slug an operator chooses for a client. The other unique
  // column of the pair, `ServiceClientKey.prefix`, is not a key a caller
  // supplies: the server draws it and draws again on a collision.
  "ServiceClient[key]": { answers: "409", decidedIn: `${S}clients/service-clients.ts` },
  "ShippingCarrier[key]": { answers: "409", decidedIn: `${S}shipping/carrier.service.ts` },
  "ShippingMethod[key]": { answers: "409", decidedIn: `${S}shipping/shipping-admin.service.ts` },
  "ShippingZone[key]": { answers: "409", decidedIn: `${S}shipping/shipping-admin.service.ts` },
  "ShortLink[key]": { answers: "409", decidedIn: `${S}seo/short-link.service.ts` },
  "Department[organizationId+key]": {
    answers: "409",
    decidedIn: `${S}department/department.service.ts`,
  },
  "StorefrontKey[key]": {
    answers: "race-resolved",
    decidedIn: `${S}organization/storefront-key.service.ts`,
    why: "minted by the server from 18 random bytes and never supplied by a caller (#1106); a collision draws another key, so no caller ever meets one",
  },
  "SpecForm[key]": { answers: "409", decidedIn: `${S}spec/spec-admin.service.ts` },
  // Per FORM since W7.20, not per group (#913): the flat metadata surface has
  // no group on its fields, so a form holding two `ram` keys answered with two
  // fields under one key.
  "SpecKey[formId+key]": { answers: "409", decidedIn: `${S}spec/spec-admin.service.ts` },
  "StockLocation[organizationId+key]": {
    answers: "no-writer",
    why: "locations are seeded; the inventory admin surface reads them and does not create them",
  },
  "StockReason[key]": { answers: "409", decidedIn: `${S}inventory/reason-admin.service.ts` },
  "StockWaitlistEntry[productUnitId+email]": {
    answers: "upsert",
    why:
      "'you are already on this list' tells whoever asked that the address is on it, so joining " +
      "twice leaves the entry where it is and answers the same way",
  },
  "TaxClass[key]": { answers: "409", decidedIn: `${S}commerce/tax/tax-admin.service.ts` },
  "TaxZone[key]": { answers: "409", decidedIn: `${S}commerce/tax/tax-admin.service.ts` },
  "Taxonomy[key]": { answers: "409", decidedIn: `${S}taxonomy/taxonomy-admin.service.ts` },
  "Term[taxonomyId+slug]": { answers: "409", decidedIn: `${S}taxonomy/term-admin.service.ts` },
  "TermsDocument[key]": { answers: "409", decidedIn: `${S}documents/terms.service.ts` },
  "WalletTopUpProduct[key]": { answers: "409", decidedIn: `${S}wallet/wallet-top-up.service.ts` },
  "UnitOfMeasure[key]": { answers: "no-writer", why: "seeded reference data; no runtime write" },
  "UploadPolicy[key]": { answers: "409", decidedIn: `${S}media/policy-admin.service.ts` },
  "User[email]": { answers: "409", decidedIn: `${S}auth/admin-auth.service.ts` },
  "User[username]": {
    answers: "no-writer",
    why: "`username` is read by the mention and sign-in resolvers; nothing in the write paths sets it",
  },
  "WalletLedgerEntry[code]": {
    answers: "no-writer",
    why: "the number a person quotes for an entry (M80 T80.3): drawn from the database's own sequence when the entry is written. No caller supplies one, and no route takes one",
  },
  "Wallet[ownerUserId+code]": {
    answers: "race-resolved",
    why:
      "a concurrent create that loses re-reads the winner and returns it — the caller asked for a " +
      "wallet with that code and there is one, so a refusal would be a lie about a race they did not lose",
  },
};

/**
 * A project's answers, from its own file (M82 T82.8): in a fork the list above
 * is a core file, so a project's table with a unique key-like column is
 * answered in `test/projects/guard-entries.ts` (`answersOnCollision`) and held
 * to the same rules. A project answers for its own constraints, from its own
 * code (the test below). The core has no such file, and this is the list above.
 */
const PROJECT = await projectGuardEntries();
const ANSWERS_ON_COLLISION: Record<string, Row> = {
  ...CORE_ANSWERS,
  ...PROJECT.answersOnCollision,
};

/**
 * The second rule's population: a refusal whose message key AND whose English
 * text both say a value is already held. Deriving from both halves is what
 * keeps "the entry is nested too deep to duplicate" out of a census about keys.
 */
const COLLISION_KEY_NAME = /(_exists|_taken|_in_use|_already_exists|_duplicate|_with_(that|this)_)/;
const COLLISION_TEXT =
  /already (exists|taken|in use)|is (already )?taken|already (registered|has)/i;

function englishCatalogue(): Map<string, string> {
  const out = new Map<string, string>();
  for (const file of sourceFiles().filter((f) => isCatalogueFile(f, "en"))) {
    for (const m of readSource(file).matchAll(
      /"([a-z0-9_]+\.[a-z0-9_.]+)":\s*(['"`])([\s\S]*?)\2\s*,/g,
    )) {
      out.set(m[1]!, m[3]!);
    }
  }
  return out;
}

/** Every `new SomethingError(...)` with the message keys it carries, paren-balanced. */
function throwSites(): { file: string; cls: string; key: string }[] {
  const out: { file: string; cls: string; key: string }[] = [];
  for (const file of sourceFiles()) {
    const source = withoutComments(readSource(file));
    for (const m of source.matchAll(/new (\w*Error)\s*\(/g)) {
      let i = m.index! + m[0].length;
      let depth = 1;
      while (i < source.length && depth > 0) {
        if (source[i] === "(") depth++;
        else if (source[i] === ")") depth--;
        i++;
      }
      const args = source.slice(m.index! + m[0].length, i - 1);
      for (const k of args.matchAll(/["'`]([a-z0-9_]+\.[a-z0-9_.]+)["'`]/g)) {
        out.push({ file, cls: m[1]!, key: k[1]! });
      }
    }
  }
  return out;
}

/**
 * The one refusal that says "already taken" and is deliberately not a 409.
 *
 * A row here is a decision with a reason, not a waiver — and the reason has to
 * be about the SURFACE, because the status of a collision is otherwise decided
 * by whichever helper the author reached for.
 */
const NOT_A_CONFLICT: Record<string, string> = {
  "account.phone_in_use":
    "`PATCH /me/profile` — the customer-facing half answers 400 and is METERED rather than " +
    "closed (#870, wave 4): the refusal is an oracle for whether a number is on an account, and " +
    "the decision recorded there is about the message rather than the class. The admin half " +
    "(`updateUserForAdmin`) answers 409, and the split is deliberate: moving the customer one is " +
    "a status change on an enumeration-sensitive path, which gets its own row and its own thought.",
};

describe("one collision, one answer (#954, #977)", () => {
  const constraints = uniqueKeyConstraints();
  const files = new Set(sourceFiles());

  it("every unique key constraint says what it answers on collision", () => {
    const undeclared = constraints.filter((id) => !(id in ANSWERS_ON_COLLISION));
    expect(
      undeclared,
      "a model gained a unique key column and nothing says what a caller gets when they supply a " +
        "value somebody already holds. That is #954 exactly: the collision is real from the " +
        "moment the index exists, and the answer is 500 until somebody writes one. Add a row to " +
        `\`CORE_ANSWERS\`; a project's table, to \`answersOnCollision\` in ${PROJECT_ENTRIES_FILE}.`,
    ).toEqual([]);
  });

  it("no row names a constraint the schema no longer has", () => {
    // A stale row is how a census keeps passing after the thing it measured
    // moved — and it is the failure mode a fail-closed rule cannot see, because
    // the rule above only looks for constraints WITHOUT rows.
    const stale = Object.keys(ANSWERS_ON_COLLISION).filter((id) => !constraints.includes(id));
    expect(stale, "a row here names a unique constraint that is gone from prisma/schema/").toEqual(
      [],
    );
  });

  it("every row that claims a 409 names a file that can raise one", () => {
    const broken: string[] = [];
    for (const [id, row] of Object.entries(ANSWERS_ON_COLLISION)) {
      if (row.answers !== "409") continue;
      if (!row.decidedIn) {
        broken.push(`${id}: claims 409 and names no file`);
        continue;
      }
      if (!files.has(row.decidedIn)) {
        broken.push(`${id}: ${row.decidedIn} does not exist`);
        continue;
      }
      if (!/ConflictError/.test(readSource(row.decidedIn))) {
        broken.push(`${id}: ${row.decidedIn} raises no ConflictError`);
      }
    }
    expect(broken, "a 409 row must name a real file that can actually produce the 409").toEqual([]);
  });

  it("a project's answers are for the project's constraints, decided in its own files", () => {
    expect(
      collisionAnswersOutsideTheProject(
        PROJECT.answersOnCollision,
        new Set(Object.keys(CORE_ANSWERS)),
      ),
      `${PROJECT_ENTRIES_FILE} answers a constraint the core answers, or from a core file. A ` +
        "project answers for its own tables; a core table's answer is the core's.",
    ).toEqual([]);
  });

  it("every row that is not a 409 says why", () => {
    const unexplained = Object.entries(ANSWERS_ON_COLLISION)
      .filter(([, row]) => row.answers !== "409" && !row.why)
      .map(([id]) => id);
    expect(
      unexplained,
      "not refusing a duplicate key is a design decision — an upsert, a resolved race, a seeded " +
        "table. Say which, so the next reader can tell a decision from an omission.",
    ).toEqual([]);
  });

  it("a refusal that says a key is taken is a ConflictError (#977)", () => {
    const catalogue = englishCatalogue();
    const sites = throwSites();
    const byKey = new Map<string, Set<string>>();
    for (const site of sites) {
      if (!byKey.has(site.key)) byKey.set(site.key, new Set());
      byKey.get(site.key)!.add(site.cls);
    }

    const offenders: string[] = [];
    for (const [key, text] of catalogue) {
      if (!COLLISION_KEY_NAME.test(key) || !COLLISION_TEXT.test(text)) continue;
      if (key in NOT_A_CONFLICT) continue;
      const classes = [...(byKey.get(key) ?? [])];
      if (classes.length === 0) continue; // catalogued, never thrown — not this rule's business
      if (classes.length !== 1 || classes[0] !== "ConflictError") {
        offenders.push(
          `${key} → ${classes.join(" + ")} (${sites
            .filter((s) => s.key === key)
            .map((s) => s.file)
            .join(", ")})`,
        );
      }
    }
    expect(
      offenders,
      "409 is the answer a client retries differently from 400: a panel handles it as 'that key " +
        "is taken, suggest another' and a 400 as 'the request is malformed, show the field " +
        "errors'. A refusal whose own message says the value is already held and whose status " +
        "says the request was malformed sends the panel down the wrong branch (#977).",
    ).toEqual([]);
  });

  it("is looking at populations that exist", () => {
    // Floors, not equalities: a new constraint should fail the rules above by
    // NAME, not this one by a number. Zero is what these guard — a regex that
    // stops matching empties every assertion above and leaves them green.
    expect(constraints.length).toBeGreaterThanOrEqual(45);
    expect(
      Object.values(ANSWERS_ON_COLLISION).filter((r) => r.answers === "409").length,
    ).toBeGreaterThanOrEqual(35);
    const catalogue = englishCatalogue();
    const collisionKeys = [...catalogue].filter(
      ([key, text]) => COLLISION_KEY_NAME.test(key) && COLLISION_TEXT.test(text),
    );
    expect(collisionKeys.length).toBeGreaterThanOrEqual(20);
  });
});
