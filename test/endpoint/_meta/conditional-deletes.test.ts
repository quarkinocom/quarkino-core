import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { functionBlocks } from "./function-blocks.js";
import { withoutComments } from "./org-scope-predicates.js";
import { inLayer } from "../../helpers/source-layers.js";
import {
  outsideTheProject,
  PROJECT_ENTRIES_FILE,
  projectGuardEntries,
} from "../../helpers/project-entries.js";

/**
 * Every single-row `delete` in `src/` is listed here (wave 3, W3.14, #842).
 *
 * ## The shape
 *
 * `prisma.X.delete({ where: { id } })` throws `P2025` when the row is not
 * there. A service that reads the row first, throws `NotFoundError` if it is
 * gone, and then calls the delete answers **404 to a caller who was simply
 * second and 500 to a caller who lost a race** — the row vanished between the
 * two statements and nothing turns the Prisma error into the documented answer.
 *
 * The repair is not a `catch`. It is `deleteIfPresent` — idiom **A** of
 * `docs/concurrency-contract.md` — which makes "already gone" a `count` instead
 * of an exception, so the pre-check disappears rather than moving.
 *
 * ## Why this file is a LIST and not a number
 *
 * The scenario that skipped over this defect said *"one of twelve call sites of
 * that shape"*. Nobody could check that sentence: it named no members, so it
 * could not be wrong and could not be acted on. It was also low — there were
 * sixty-two.
 *
 * A pinned count records its MEMBERS, never its total. Adding a bare delete
 * fails this file; repairing one fails it too, which is the point — both are
 * deliberate edits, and neither can happen quietly.
 *
 * ## 🔴 The entries below are a BACKLOG, not an approval
 *
 * W3.14 repaired the six the tests had already pinned. The rest are the same
 * shape, still unrepaired, and each will answer 500 to the loser of a race if
 * its caller pre-checks. Nothing here says they are fine.
 */

/**
 * The six W3.14 repaired. Listed separately so the repair cannot be undone
 * quietly: a bare delete reappearing on one of these paths fails with a message
 * about #842 rather than as an unexplained diff in the list below.
 */
const REPAIRED = [
  "deleteCampaign",
  "deleteCoupon",
  "deleteZone",
  "deleteMethod",
  "deleteRate",
  "deleteCarrier",
] as const;

/** Every remaining single-row delete of the core's, as `file :: function`. */
const CORE_REMAINING: readonly string[] = [
  "src/repositories/account/address.repository.ts :: deleteAddress",
  "src/repositories/account/user-phone.repository.ts :: deletePhone",
  "src/repositories/admin/saved-view.repository.ts :: deleteView",
  "src/repositories/automation/automation.repository.ts :: deleteAutomationProvider",
  "src/repositories/cart/cart.repository.ts :: mergeGuestIntoUser",
  "src/repositories/catalog/entry-price.repository.ts :: deleteEntryPrice",
  "src/repositories/commerce/customer-group.repository.ts :: deleteCustomerGroup",
  "src/repositories/commerce/customer-group.repository.ts :: deletePriceList",
  "src/repositories/content/collection.repository.ts :: deleteCollection",
  "src/repositories/content/collection.repository.ts :: removeCollectionItem",
  "src/repositories/content/content-field.repository.ts :: deleteContentField",
  "src/repositories/content/entry-block.repository.ts :: removeBlock",
  "src/repositories/content/entry-layout.repository.ts :: removeRow",
  "src/repositories/currency/currency.repository.ts :: deleteCurrency",
  "src/repositories/export/export-schedule.repository.ts :: deleteExportSchedule",
  "src/repositories/fields/field-set.repository.ts :: deleteFieldSet",
  "src/repositories/form/form-field.repository.ts :: deleteFieldDefinition",
  "src/repositories/form/form.repository.ts :: deleteForm",
  "src/repositories/geo/division.repository.ts :: deleteDivision",
  "src/repositories/media/asset.repository.ts :: deleteAsset",
  "src/repositories/media/upload-policy.repository.ts :: deleteUploadPolicy",
  "src/repositories/menu/menu.repository.ts :: deleteMenu",
  "src/repositories/menu/menu.repository.ts :: deleteMenuItem",
  "src/repositories/notifications/notification.repository.ts :: deleteChannel",
  "src/repositories/notifications/notification.repository.ts :: deleteEventChannelRow",
  "src/repositories/notifications/notification.repository.ts :: deletePushSubscription",
  "src/repositories/notifications/notification.repository.ts :: deleteTemplate",
  "src/repositories/order/order-workflow.repository.ts :: deleteOrderState",
  "src/repositories/order/order-workflow.repository.ts :: deleteOrderTransition",
  "src/repositories/reports/report-schedule.repository.ts :: deleteSchedule",
  "src/repositories/settings/setting.repository.ts :: deleteSetting",
  "src/repositories/shipping/slot.repository.ts :: deleteSlot",
  "src/repositories/spec/spec.repository.ts :: deleteForm",
  "src/repositories/spec/spec.repository.ts :: deleteGroup",
  "src/repositories/spec/spec.repository.ts :: deleteKey",
  "src/repositories/taxonomy/taxonomy.repository.ts :: deleteTaxonomy",
  "src/repositories/taxonomy/taxonomy.repository.ts :: deleteTerm",
  "src/repositories/user/profile-field.repository.ts :: deleteProfileField",
  "src/services/authz/role-admin.service.ts :: deleteRoleForAdmin",
  "src/services/content/glossary.service.ts :: deleteGlossaryTerm",
  "src/services/content/shared-fields.ts :: releaseStaleClaims",
  "src/services/import/import.service.ts :: createImport",
  "src/services/inventory/reason-admin.service.ts :: deleteStockReasonForAdmin",
  "src/services/invoice/render.service.ts :: sweepExpiredRenders",
  "src/services/labels/label.service.ts :: deleteLabel",
  "src/services/membership/plan.service.ts :: deletePlan",
  "src/services/membership/plan.service.ts :: deletePlanCategory",
  "src/services/order/order-desk.service.ts :: dropDraftLine",
  "src/services/order/order-edit.service.ts :: removeLineFromOrder",
  "src/services/organization/membership-admin.service.ts :: removeMember",
  "src/services/organization/organization-admin.service.ts :: deleteOrganization",
  "src/services/privacy/deferred-erasure.service.ts :: dischargeDueErasures",
  "src/services/remarks/remark.service.ts :: deleteRemark",
  "src/services/reports/annotations.ts :: deleteReportAnnotation",
  "src/services/seo/redirect.service.ts :: deleteRedirect",
  "src/services/seo/short-link.service.ts :: deleteShortLink",
];

/**
 * A project's single-row deletes that must throw, from its own file (M82
 * T82.8), each with why: in a fork the list above is a core file. A project
 * decides about its own files only (the test below). The core has no such
 * file. A project's first answer is `deleteIfPresent`, which needs no entry.
 */
const PROJECT = await projectGuardEntries();
const REMAINING: readonly string[] = [...CORE_REMAINING, ...Object.keys(PROJECT.bareDeletes ?? {})];

/**
 * Every `X.delete({` in a function body, with comments stripped.
 *
 * 🔴 The strip matters: `claim.ts`'s docblock shows the shape it replaces, and
 * counting a documentation EXAMPLE as a call site would make this file report a
 * defect in the helper written to remove it.
 */
function bareDeletes(): string[] {
  const files = execFileSync(
    "bash",
    ["-lc", "grep -rl '\\.delete({' src --include='*.ts' | grep -v generated | sort"],
    { encoding: "utf8" },
  )
    .trim()
    .split("\n")
    .filter(Boolean);

  const found: string[] = [];
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    for (const fn of functionBlocks(source)) {
      const code = withoutComments(fn.source);
      if (/\.delete\(\{/.test(code)) found.push(`${file} :: ${fn.name}`);
    }
  }
  return [...new Set(found)].sort();
}

describe("single-row deletes are enumerated (#842)", () => {
  it("the list of bare deletes is exactly what is declared here", () => {
    const found = bareDeletes();
    const added = found.filter((site) => !REMAINING.includes(site));
    const gone = REMAINING.filter((site) => !found.includes(site));

    expect(
      added,
      "a new `prisma.X.delete({ … })`. It throws `P2025` on a vanished row, so a " +
        "caller that pre-checks answers 500 to the loser of a race. Use " +
        "`deleteIfPresent` (idiom A), or add it here and say why it must throw (a project's, " +
        `under \`bareDeletes\` in ${PROJECT_ENTRIES_FILE}):\n  ` +
        added.join("\n  "),
    ).toEqual([]);
    expect(
      gone,
      "these are declared and no longer exist. If you repaired them, delete the " +
        "rows — the list is the record of what is LEFT:\n  " +
        gone.join("\n  "),
    ).toEqual([]);
  });

  it("a project's entries name the project's files alone, and say why", () => {
    expect(
      outsideTheProject(PROJECT.bareDeletes),
      `${PROJECT_ENTRIES_FILE} decides for a core file's delete; that is the core's.`,
    ).toEqual([]);
    const unexplained = Object.entries(PROJECT.bareDeletes ?? {})
      .filter(([, why]) => why.trim() === "")
      .map(([site]) => site);
    expect(unexplained, "a project's bare delete that says no why").toEqual([]);
  });

  it("the six W3.14 repaired have not grown one back", () => {
    const found = bareDeletes();
    const regressed = REPAIRED.filter((fn) => found.some((site) => site.endsWith(`:: ${fn}`)));
    expect(
      regressed,
      "#842 repaired these to conditional deletes. A bare `delete` here puts the " +
        "500 back:\n  " +
        regressed.join("\n  "),
    ).toEqual([]);
  });

  it("is not vacuous: the scan finds the population it is about", () => {
    // A `grep` that matched nothing, or a splitter that returned no blocks,
    // would satisfy both clauses above while saying nothing at all.
    const found = bareDeletes();
    expect(found.length, "the scan found no single-row deletes anywhere").toBeGreaterThan(30);
    expect(
      found.some((site) => inLayer(site, "repositories")),
      "no repository site found — the scan is looking in the wrong place",
    ).toBe(true);
  });
});
