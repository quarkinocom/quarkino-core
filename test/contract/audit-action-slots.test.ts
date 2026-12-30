import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../../src/app.js";
import { runInComposition, type Composition } from "../../src/modules/composed.js";
import { composeUnits } from "../../src/modules/composition.js";
import type { Contributions } from "../../src/modules/contributions.js";
import { defineModule } from "../../src/modules/define.js";
import { KERNEL_DOMAIN } from "../../src/modules/kernel/domain.js";
import { selectModules } from "../../src/modules/selection.js";
import type { ModuleDefinition } from "../../src/modules/types.js";
import {
  AuditAction,
  KERNEL_AUDIT_ACTIONS,
  declaredAuditActions,
  isDeclaredAuditAction,
  recordAudit,
} from "../../src/services/audit/audit.service.js";
import {
  defineAuditAction,
  type AuditActionDefinition,
  type DeclaredAuditActionKey,
} from "../../src/services/audit/define.js";
import { sampleAuditAction } from "../fixtures/modules/sample/contributions.js";
import { sampleModule } from "../fixtures/modules/sample/module.js";
import { asDeveloper } from "../helpers/actors.js";
import { prisma, resetDatabase } from "../helpers/db.js";

/**
 * The `auditActions` slot's contract (M81 T81.19).
 *
 * What is worth recording is an action a unit declares: the kernel the values
 * of its registry, a module its own, keyed for it. `recordAudit` writes an
 * action composed where it runs and refuses any other without throwing. The
 * probe below is a module made here, composed into a running app, so what is
 * asserted is what the log does with an action the kernel never listed.
 */

const FIRST_PARTY = ["content", "commerce", "engagement"] as const;
const compose = (...modules: ModuleDefinition[]): Composition =>
  composeUnits(selectModules([...FIRST_PARTY, ...modules]).units);

const probe = (contributes: Contributions, id = "probe_audit") =>
  defineModule({
    id,
    label: "Probe audit",
    description: "Declares an audit action, to be composed or refused.",
    dependsOn: [],
    contributes,
  });
const refusal = (...modules: ModuleDefinition[]): string | null => {
  try {
    compose(...modules);
    return null;
  } catch (error) {
    return (error as Error).message;
  }
};
/** An entry as it would arrive from an untyped edge, never held to `defineAuditAction`. */
const raw = (key: string, label = "Raw"): AuditActionDefinition => ({
  key: key as DeclaredAuditActionKey,
  label,
});

const PROBE_POKED = defineAuditAction({ key: "probe_audit.thing.poked", label: "Thing poked" });
const probeModule = probe({ auditActions: [PROBE_POKED] });

describe("what a definition is held to", () => {
  it("accepts a key of three dotted parts and returns it frozen, with its label", () => {
    expect(PROBE_POKED).toEqual({ key: "probe_audit.thing.poked", label: "Thing poked" });
    expect(Object.isFrozen(PROBE_POKED)).toBe(true);
  });

  it("refuses a key that is not `<unit>.<subject>.<verb>` in lower case", () => {
    for (const key of [
      "",
      "poked",
      "probe.poked",
      "probe.thing.poked.twice",
      "Probe.thing.poked",
    ]) {
      expect(() => defineAuditAction({ key, label: "x" }), key).toThrow(
        /a module's action is keyed `<unit>\.<subject>\.<verb>`/,
      );
    }
  });

  it("refuses an action with no label", () => {
    expect(() => defineAuditAction({ key: "probe.thing.poked", label: " " })).toThrow(
      /it must have a label/,
    );
  });
});

describe("the kernel's registry, through the slot", () => {
  it("no existing key changes: the registry's values are the 403 they are, in their order", () => {
    // Taken from the registry before the list was opened. A renamed value would
    // orphan every row already written under it; an added one changes this
    // digest on purpose, in the commit that adds it.
    //
    // M81 T81.13: + the four of a service client (`service_client.created`,
    // `.updated`, `.key_issued`, `.key_revoked`), appended. The 243 before
    // them are held to the digest they had, so the re-pin cannot cover a
    // rename among them.
    //
    // M81 T81.17: + the five of a broadcast (`broadcast.created`, `.updated`,
    // `.previewed`, `.sent`, `.cancelled`), appended. The 247 before them are
    // held to the digest T81.13 pinned, and the 243 to theirs.
    //
    // M81 T81.14: + the three of a customer's own password
    // (`account.password.set`, `.change`, `.remove`), appended. The 252 before
    // them are held to the digest T81.17 pinned.
    //
    // #1347: + `product_option_media.write`, appended. The 255 before it are
    // held to the digest T81.14 pinned.
    //
    // #1246: + the three of a webhook subscription
    // (`webhook_subscription.created`, `.updated`, `.deleted`), appended after
    // it. The 256 before them are held to the digest #1347 pinned.
    //
    // #1246 T6: + the three of a subscription's secret, re-send and test
    // (`webhook_subscription.secret_rotated`, `.delivery_resent`,
    // `.test_sent`), appended. The 259 before them are held to the digest the
    // first three pinned.
    //
    // #1468: + the four of a payment method (`payment_method.create`,
    // `.update`, `.trash`, `.restore`), appended. The 262 before them are held
    // to the digest #1246 T6 pinned.
    //
    // D9 of #1470: + `queue.job_retried`, appended. The 266 before it are held
    // to the digest #1468 pinned.
    //
    // D5 of #1470: + the four of a stocktake (`stocktake.opened`, `.counted`,
    // `.completed`, `.abandoned`), appended. The 267 before them are held to the
    // digest D9 pinned.
    //
    // D6 of #1470: + the three of a return reason (`claim_reason.create`,
    // `.update`, `.delete`) and `claim.raised_at_desk`, appended. The 271 before
    // them are held to the digest D5 pinned.
    //
    // D3, D1 and D7 of #1470: + `media.metadata_update`,
    // `fiscal_document.render_requested` and `tax_zone.delete`, appended. The 275
    // before them are held to the digest D6 pinned.
    //
    // F-009 of #4: + `account.passkey.add` and `.remove`, appended. The 278
    // before them are held to the digest D3, D1 and D7 pinned.
    //
    // F-068 of #6: + `user.phone_change`, appended. The 280 before it are held
    // to the digest F-009 pinned.
    //
    // F-101 of #9: + `order.payment_returned`, appended. The 281 before it are
    // held to the digest F-068 pinned.
    //
    // F-226 of #14: + the three of a model vendor's configuration
    // (`automation_provider.create`, `.update`, `.delete`), appended. The 282 before
    // them are held to the digest F-101 pinned.
    //
    // F-175 of #13: + `content.field_option_removed`, appended. The 285 before it
    // are held to the digest F-226 pinned.
    //
    // F-213 of #12: + `tax_rate.delete`, appended. The 286 before it are held to
    // the digest F-175 pinned.
    //
    // F-222 of #15: + `form_submission.file_downloaded`, appended. The 287 before it
    // are held to the digest F-213 pinned.
    //
    // F-039 and F-040 of #7: + the nine of an organisation, its members and its
    // invitations (`organization.*`), `history.restore`, `refund_attempt.resolve`,
    // `case_document.reviewed` and `import.apply`, appended. The 288 before them
    // are held to the digest F-222 pinned.
    //
    // F-231 of #3: + `timeline_node.record`, appended. The 301 before it are held to
    // the digest F-040 pinned.
    //
    // F-151 of #11: + `subscription.usage`, appended. The 302 before it are held to
    // the digest F-231 pinned.
    //
    // F-572 of #7: + `report_annotation.delete`, appended. The 303 before it are held to
    // the digest F-151 pinned.
    //
    // F-319 of #3: + the four of the glossary (`glossary_term.create`, `.update`,
    // `.delete`, `.import`), appended. The 304 before them are held to the digest
    // F-572 pinned.
    //
    // F-277 and remarks: + `user.second_factor_remove` and `remark.delete`, appended.
    // The 308 before them are held to the digest F-319 pinned.
    //
    // #134: + `retention.purge_now`, appended. The 310 before it are held to the
    // digest the glossary pinned.
    //
    // #132: + `stock.transfer`, appended. The 311 before it are held to the digest
    // `retention.purge_now` pinned.
    //
    // F-520 of #12: + `claim.moved`, appended. The 312 before it are held to the digest the
    // transfer pinned.
    //
    // F-343 of #13: + `content.field_widened`, appended. The 313 before it are held
    // to the digest #134 pinned.
    //
    // #16 round 2 (F-545): + `chat_bot.update_retried` and `chat_bot.update_settled`,
    // appended. The 314 before them are held to the digest #134 pinned.
    //
    //
    // #17 round 2: + `media.deleted`, `media.focal_point_set`, `media.poster_set`,
    // appended. The 316 before them are held to the digest the retention purge
    // pinned (the last line below).
    //
    //
    // F-374 and F-398 of #14: + `entry_block.write` and `entry_row.write`, appended. The 319 before
    // them are held to the digest the field widening pinned.
    //
    // #158 (storage locations, part 2): + five `storage_location.*` and `storage.*` actions,
    // appended. The 329 before them are held to the digest the form and tax audit pinned.
    const values = Object.values(AuditAction);
    //
    // #158 (part 3): + `media.private_link_minted`, `media.private_link_downloaded` and
    // `payment_receipt.opened`, appended. The 334 before them are held to part 2's digest.
    //
    // #158 (part 4): + five `storage_migration.*` actions, `storage.fallback_set` and
    // `storage.mirror_set`, appended. The 337 before them are held to part 3's digest.
    //
    // Division packs: + `division_pack.requested` and `division_pack.finished`, appended. The
    // 344 before them are held to #158 part 4's digest.
    // #181 (departments): + the six of a team (`department.create`, `.update`, `.delete`,
    // `.member_add`, `.member_update`, `.member_remove`), appended after the packs'. The 346
    // before them are held to the digest the division packs pinned.
    //
    // #20 D14 (D-012 C): + `message_override.set` and `message_override.removed`, appended
    // after the departments'. The 352 before them are held to the digest #181 pinned.
    //
    // #181 B2: + `account.admin_reach_granted` and `account.admin_reach_revoked`, appended
    // after the overrides'. The 354 before them are held to the digest D14 pinned.
    //
    // #182 C5b: + the thirteen of the operator's helpdesk writes (`helpdesk.message.posted`,
    // `.edited`, `.redacted`; `helpdesk.conversation.claimed`, `.released`, `.assigned`,
    // `.updated`, `.followed`, `.unfollowed`, `.spam_marked`, `.intervened`;
    // `helpdesk.ticket.created`, `.updated`), appended after B2's. The 356 before them are held
    // to B2's digest.
    //
    // + `auth.otp.test_number`, appended after the helpdesk's. The 369 before it are held to
    // C5b's digest.
    //
    // #222: + `broadcast.deleted`, appended after it. The 370 before it are held to the
    // test number's digest.
    //
    // #252: + `user.phone_override`, appended after it; then gift packaging:
    // + `gift_packaging_option.create`, `.update` and `.delete`. The 371 before
    // them are held to the broadcast's digest.
    //
    // #182 C8: + `helpdesk.department_settings.updated`, appended after gift packaging's.
    // The 375 before it are held to gift packaging's digest.
    //
    // #182 C12: + `helpdesk.conversations.backstop_purged`, appended after C8's.
    //
    // #182 C11: + `helpdesk.canned_reply.created`, `.updated`, `.deleted` and
    // `helpdesk.guest_link.reissued`, appended after C12's.
    //
    // #183 D2: + `helpdesk.widget.created`, `.updated`, `.revoked`, `.secret_rotated` and
    // `helpdesk.visitor.linked`, appended after C11's. The 381 before them are held to C11's
    // digest.
    //
    // #183 D6: + `helpdesk.chat.ended`, `helpdesk.conversation.transferred` and
    // `helpdesk.conversation.converted_to_ticket`, appended after D2's. The 386 before them
    // are held to D2's digest.
    //
    // #183 D9: + `helpdesk.visitor.banned` and `.unbanned`, appended after D6's. The 389
    // before them are held to D6's digest.
    //
    // #183 (the desk picker): + `helpdesk.operator.chat_limit_updated`, appended after D9's.
    // The 391 before it are held to D9's digest.
    //
    // #205: + the two of a refresh token presented again (`account.session.reuse_ended`,
    // `.reuse_answered`), appended. The 392 before them are held to the desk picker's digest.
    //
    // #348: + `wallet.balance_corrected`, appended. The 394 before it are held to #205's digest.
    //
    // #341: + `layout_template.write`, appended.
    //
    // #341: + `stock_location.write`, appended.
    //
    // #190: + `account.password_reset.console`, appended.
    //
    // #274: + `import.cancel`, appended.
    //
    // #349: + `export_schedule.retarget`, appended. The 399 before it are held to their digest.
    //
    // + `newsletter_subscriber.unsubscribe` and `media.rescan`, appended. The 400 before it are held to theirs.
    //
    // #79: + `order.excess_refunded`, appended.
    //
    // #367: + `automation_provider.verify`, then `upload_policy.regenerate`, appended. The 403
    // before them are held to their digest.
    expect(values).toHaveLength(405);
    expect(new Set(values).size).toBe(405);
    expect(values.slice(403)).toEqual(["automation_provider.verify", "upload_policy.regenerate"]);
    expect(createHash("sha256").update(values.slice(0, 403).join("\n")).digest("hex")).toBe(
      "a2b91ed00749231baaac10ec17ac21b8cdd21c297a29cdc1efc136d7e05e2295",
    );
    expect(createHash("sha256").update(values.slice(0, 243).join("\n")).digest("hex")).toBe(
      "636ae3f11f75421505002eeac3f2517ea193e25e917de1878d693d4e19bf9d53",
    );
    expect(createHash("sha256").update(values.slice(0, 247).join("\n")).digest("hex")).toBe(
      "1c148c2f8a852342d53f888a2877dcd5cbddcfe6f48e9243fdefebc9545cc05d",
    );
    expect(createHash("sha256").update(values.slice(0, 252).join("\n")).digest("hex")).toBe(
      "6aab09c31ff347d3a3abb0d366379c1d5217272c575903569d7000fd823c596c",
    );
    expect(createHash("sha256").update(values.slice(0, 255).join("\n")).digest("hex")).toBe(
      "362c2e436735003a241d49bc4de862091e387874e761caced0b333ee29f452b2",
    );
    expect(createHash("sha256").update(values.slice(0, 256).join("\n")).digest("hex")).toBe(
      "b65e496f0d6ba43763653c91ce7e68a4e4bd07d1c6a8f1978541bf79cbe256d0",
    );
    expect(createHash("sha256").update(values.slice(0, 259).join("\n")).digest("hex")).toBe(
      "d07216013d0c26d59aa160c7a0d5ef69a72a310653aee073ca955e813247207a",
    );
    expect(createHash("sha256").update(values.slice(0, 262).join("\n")).digest("hex")).toBe(
      "eab4762027c1051acd0cef171b3c68b0c485b75bb9d1c895f7662c0c536ff2bc",
    );
    expect(createHash("sha256").update(values.slice(0, 266).join("\n")).digest("hex")).toBe(
      "e01312d81777fb90ba63c25ca278dd7b4a4e56ff21a198e11acf46a068b761cd",
    );
    expect(createHash("sha256").update(values.slice(0, 267).join("\n")).digest("hex")).toBe(
      "72e902a63f746614d20c8b91878161ed53bb120a87c5331b3b36057611837673",
    );
    expect(createHash("sha256").update(values.slice(0, 271).join("\n")).digest("hex")).toBe(
      "0e0622aa537080658779c993903be8772209a91227ffa0ef4fc47e8da3e40c8b",
    );
    expect(createHash("sha256").update(values.slice(0, 275).join("\n")).digest("hex")).toBe(
      "2ac73d95e31cbcd83acc58634dc7fcaf1d37978536ded3699b754715aa03a4d3",
    );
    expect(createHash("sha256").update(values.slice(0, 278).join("\n")).digest("hex")).toBe(
      "9168b350695b2dd7a26e6f25ea82219a4898dbb7fa5f46643d7b02ff17c1e595",
    );
    expect(createHash("sha256").update(values.slice(0, 280).join("\n")).digest("hex")).toBe(
      "971786cba79f7fad93154fd8bc2bc676d9441545de658d20db2fbdc280477947",
    );
    expect(createHash("sha256").update(values.slice(0, 281).join("\n")).digest("hex")).toBe(
      "348cb5d962dbbdc6b2e179db3f9b2292d49d2c12d5aaa5de382660de522d2035",
    );
    expect(createHash("sha256").update(values.slice(0, 282).join("\n")).digest("hex")).toBe(
      "5d28c11c8f92d1e748913a6ea5d41c4e6bab9e753cac231149737c57ab2f56bb",
    );
    expect(createHash("sha256").update(values.slice(0, 285).join("\n")).digest("hex")).toBe(
      "186c0afb44b252a5da6b89323db36ac65c3fb0fdc3c653b6d0bbb5adbce36743",
    );
    expect(createHash("sha256").update(values.slice(0, 286).join("\n")).digest("hex")).toBe(
      "2591cebb36c85b526a375a65941b3603c79dc94b0eb5cae99a9a8ae1324a2a77",
    );
    expect(createHash("sha256").update(values.slice(0, 287).join("\n")).digest("hex")).toBe(
      "97a0a30528c5c8de50150dcd39de33f0d2fab0cb59992556c6e5c6876239c31d",
    );
    expect(createHash("sha256").update(values.slice(0, 288).join("\n")).digest("hex")).toBe(
      "e7aa60b29cf29838e0c60e1e218227d1d3df855f2aab61a3fbec1f3f5ff67514",
    );
    expect(createHash("sha256").update(values.slice(0, 301).join("\n")).digest("hex")).toBe(
      "59356f3564824af39ef2234e242b2b992249a0cf3e5da2b294f6232367775ec7",
    );
    expect(createHash("sha256").update(values.slice(0, 302).join("\n")).digest("hex")).toBe(
      "2fc65e727edb5a6ba394fa544f9b685164bf3d710db75b8d6cb956c14ecd9539",
    );
    expect(createHash("sha256").update(values.slice(0, 303).join("\n")).digest("hex")).toBe(
      "4054a762322fe021f2845345ea09a739f5f6e90fbc7f9c904836c11808714f7d",
    );
    expect(createHash("sha256").update(values.slice(0, 304).join("\n")).digest("hex")).toBe(
      "096b20cb0d2562a19d57b4d4c8e4e622f4eb8300ca75bb8d618b391ddb7004c0",
    );
    expect(createHash("sha256").update(values.slice(0, 308).join("\n")).digest("hex")).toBe(
      "de3c6e060d7bfeb2018c918f7a96085092803d5e177c30d60d0aaebd0a05f27a",
    );
    expect(createHash("sha256").update(values.slice(0, 310).join("\n")).digest("hex")).toBe(
      "deedad7f6ca3618685f92df719fb442549e422d553dd0d5fd0e5e8b7ab2a884f",
    );
    expect(createHash("sha256").update(values.slice(0, 311).join("\n")).digest("hex")).toBe(
      "2ad88bf2c44745e07f49e6ff7a1f25ba363a009ae2347a78d152d5ef32155380",
    );
    expect(createHash("sha256").update(values.slice(0, 312).join("\n")).digest("hex")).toBe(
      "88a2ebe23c610f2f3f4ea9ccb1cf049e13098ac39e39a98fc9ed0896f8d211b0",
    );
    expect(createHash("sha256").update(values.slice(0, 313).join("\n")).digest("hex")).toBe(
      "55dcbedc5030bc91456ae27b8124e27629feef7f72b2bf6dd51bdfe6bfd122c4",
    );
    expect(createHash("sha256").update(values.slice(0, 314).join("\n")).digest("hex")).toBe(
      "e100b631bd05e8032c9786eb89d366bf2e9a772c2a85ece5933e43b7c0529641",
    );
    expect(createHash("sha256").update(values.slice(0, 316).join("\n")).digest("hex")).toBe(
      "c9016749f8041d219ee0d9c0dd146673a508c16cdf9f0d12409ecb0b3c81d94c",
    );
    expect(createHash("sha256").update(values.slice(0, 319).join("\n")).digest("hex")).toBe(
      "af077d865b8a03986746c25cad08913c2142bb3ffb99a6003414375aa538ee9a",
    );
    expect(createHash("sha256").update(values.slice(0, 329).join("\n")).digest("hex")).toBe(
      "2ab3fa1a33a605021865333d61ff454a39484550927445f1ffa9b0a3717a359c",
    );
    expect(createHash("sha256").update(values.slice(0, 334).join("\n")).digest("hex")).toBe(
      "ebc00435ca6b2113c1e3a6b50ec168612cdf1c483005a69c4e830008c5d4c6b6",
    );
    expect(createHash("sha256").update(values.slice(0, 337).join("\n")).digest("hex")).toBe(
      "7ea8d499b67b4c2b9a99bd8d3478ab47a0f4d15b6a16e77ffe32f72c1e068f71",
    );
    expect(createHash("sha256").update(values.slice(0, 344).join("\n")).digest("hex")).toBe(
      "3eacc27d7cb40f28eb9d26144dcf05d1896762fcddcac16a45401462a2e0108c",
    );
    expect(createHash("sha256").update(values.slice(0, 346).join("\n")).digest("hex")).toBe(
      "1d54760e9727202ee961cb0de4310d7c3db099e4f696383f6a869c6f8a519cba",
    );
    expect(createHash("sha256").update(values.slice(0, 352).join("\n")).digest("hex")).toBe(
      "3243a44f4e7743747b46a129c24b2af8dfdf33977bd77445b90b5460dc0f0707",
    );
    expect(createHash("sha256").update(values.slice(0, 354).join("\n")).digest("hex")).toBe(
      "11745b1f2d0d122f1acf11e6ec760439a41194e08d522acf23f39f77354f3627",
    );
    expect(createHash("sha256").update(values.slice(0, 356).join("\n")).digest("hex")).toBe(
      "f323e6d9bae280968bc1b187ca3d083ad17bf7a2d8b325d3741966decdae9dc7",
    );
    expect(createHash("sha256").update(values.slice(0, 369).join("\n")).digest("hex")).toBe(
      "a0572c9676b168e8df9179047580f24dfce68e3557bb0395dd3565d9a91c3995",
    );
    expect(createHash("sha256").update(values.slice(0, 370).join("\n")).digest("hex")).toBe(
      "2ff36e8427a834471b0b523531a9c848aca1043645d20ea3aae3bca9eab721fc",
    );
    expect(createHash("sha256").update(values.slice(0, 371).join("\n")).digest("hex")).toBe(
      "d66f37439bba55f7370a54ba05c635a9147e79ab966daba788961bf9f444fe3b",
    );
    expect(createHash("sha256").update(values.slice(0, 372).join("\n")).digest("hex")).toBe(
      "775fdf921b0bbeeb252fa40e9f3528b21080ee8b312e2ed46009c252fb453ac0",
    );
    expect(createHash("sha256").update(values.slice(0, 375).join("\n")).digest("hex")).toBe(
      "3660104da12d5152a7de704cbeea40b84ce2426b5775880b854e75479c628e42",
    );
    expect(createHash("sha256").update(values.slice(0, 381).join("\n")).digest("hex")).toBe(
      "4b66ac1c4048fcf204104a72e056137293ffbc5fd8a6bf75db6340ea6391903c",
    );
    expect(createHash("sha256").update(values.slice(0, 386).join("\n")).digest("hex")).toBe(
      "eac54d266a0e2609b937b34edba36f0d9c0edb59433d2e84a0dab4ff9b32dff9",
    );
    expect(createHash("sha256").update(values.slice(0, 389).join("\n")).digest("hex")).toBe(
      "2546efff2751652da892573d7e3c9929066d2fa7ed45e70cc732ef66f57a977f",
    );
    expect(createHash("sha256").update(values.slice(0, 391).join("\n")).digest("hex")).toBe(
      "6de697581a01b5df0accfac67e270ce2d941f690786b09cc6fdce4bbe48975c3",
    );
    expect(createHash("sha256").update(values.slice(0, 392).join("\n")).digest("hex")).toBe(
      "1192e39571c9d0f7e488e3684b76ad46d5a69eccd93b5ad5c1f8c8117243531a",
    );
    expect(createHash("sha256").update(values.slice(0, 394).join("\n")).digest("hex")).toBe(
      "ece08dc523428b31b8ae61970e401128a6bd065ce2d441b6b2d3130d2b4b046d",
    );
    expect(createHash("sha256").update(values.slice(0, 395).join("\n")).digest("hex")).toBe(
      "a100f1ce652c1c2b7cf239b1086c5547308a8f56d80a21cc4a4ae004764307d0",
    );
    expect(createHash("sha256").update(values.slice(0, 396).join("\n")).digest("hex")).toBe(
      "bca71e2d87747a5c1ba616ea2e45f893ff9e077158e07d29f44ee83523870f11",
    );
    expect(createHash("sha256").update(values.slice(0, 397).join("\n")).digest("hex")).toBe(
      "498c710885ad4fcf7d42aaf14c8a744b9485bf03eca7a9b04694d9ef7b886c11",
    );
    expect(createHash("sha256").update(values.slice(0, 398).join("\n")).digest("hex")).toBe(
      "437d99028d0501f8ed70fc4ea982d62865f745b0b21549e47c7f216dd1b3100c",
    );
    expect(createHash("sha256").update(values.slice(0, 399).join("\n")).digest("hex")).toBe(
      "6f2afee0da2f711725efe100e0f1b6e3821ab2b8e13e5cd711b1359df7221a23",
    );
    expect(createHash("sha256").update(values.slice(0, 400).join("\n")).digest("hex")).toBe(
      "6c72f5c00332bd1b0496521a6c62e2a24c6aaee6ef0d505cc883663096128428",
    );
    expect(createHash("sha256").update(values.slice(0, 402).join("\n")).digest("hex")).toBe(
      "e7656165fc11d30fd8731cd8d69644d641487f685ba92f38b82a08fa0abbfbd8",
    );
  });

  it("the kernel contributes exactly its registry's values, each under its own name", () => {
    expect(KERNEL_DOMAIN.auditActions).toBe(KERNEL_AUDIT_ACTIONS);
    expect(KERNEL_AUDIT_ACTIONS.map((action) => action.key)).toEqual(Object.values(AuditAction));
    const composed = compose().slot<AuditActionDefinition>("auditActions");
    expect(composed.owned.map((owned) => [owned.owner, owned.entry.key])).toEqual(
      Object.values(AuditAction).map((key) => ["kernel", key]),
    );
    for (const action of KERNEL_AUDIT_ACTIONS) expect(action.label.trim(), action.key).not.toBe("");
  });

  it("with nothing composed the registry answers with the kernel's, as a script reads it", () => {
    expect(declaredAuditActions()).toEqual([...KERNEL_AUDIT_ACTIONS]);
    expect(isDeclaredAuditAction(AuditAction.CrossOrganizationRead)).toBe(true);
    expect(isDeclaredAuditAction("bulk.users.sample_touch")).toBe(true);
    expect(isDeclaredAuditAction(PROBE_POKED.key)).toBe(false);
  });
});

describe("what composes", () => {
  it("composes a unit's action after the kernel's, and nowhere the unit is not", () => {
    runInComposition(compose(probeModule), () => {
      expect(isDeclaredAuditAction(PROBE_POKED.key)).toBe(true);
      expect(declaredAuditActions().at(-1)).toBe(PROBE_POKED);
    });
    runInComposition(compose(), () => {
      expect(isDeclaredAuditAction(PROBE_POKED.key)).toBe(false);
      expect(isDeclaredAuditAction(sampleAuditAction.key)).toBe(false);
    });
    runInComposition(compose(sampleModule), () => {
      expect(isDeclaredAuditAction(sampleAuditAction.key)).toBe(true);
    });
  });

  it("AC4: a key two units declare is refused, naming both", () => {
    const first = probe({ auditActions: [raw("one.thing.poked")] }, "one");
    const second = probe({ auditActions: [raw("one.thing.poked")] }, "two");
    expect(refusal(first)).toBeNull();
    const message = refusal(first, second);
    expect(message).toMatch(/"one\.thing\.poked" is contributed to auditActions twice/);
    expect(message).toMatch(/by "one" and by "two"/);
  });

  it("AC4: a module declaring one of the kernel's values is refused the same way", () => {
    const message = refusal(probe({ auditActions: [raw(AuditAction.IdentityLinked)] }));
    expect(message).toMatch(/"identity\.linked" is contributed to auditActions twice/);
    expect(message).toMatch(/by "kernel" and by "probe_audit"/);
  });

  it("refuses a module's action keyed for another unit, or in the kernel's shape", () => {
    expect(refusal(probe({ auditActions: [raw("commerce.order.poked")] }))).toMatch(
      /"probe_audit" declares the audit action "commerce\.order\.poked", which is not keyed for it/,
    );
    expect(refusal(probe({ auditActions: [raw("thing.poked")] }))).toMatch(
      /"probe_audit" declares the audit action "thing\.poked", which is not keyed for it/,
    );
  });

  it("refuses an entry that was never held to the definition's rules, naming the unit", () => {
    const message = refusal(probe({ auditActions: [raw("probe_audit.thing.poked", "")] }));
    expect(message).toMatch(/"probe_audit" contributes "probe_audit\.thing\.poked"/);
    expect(message).toMatch(/it must have a label/);
  });
});

describe("recordAudit, with a module's action", () => {
  let app: FastifyInstance;
  let composition: Composition;

  beforeAll(async () => {
    app = await buildApp({ modules: [...FIRST_PARTY, probeModule] });
    await app.ready();
    composition = compose(probeModule);
  });
  afterAll(async () => {
    await app?.close();
    await resetDatabase();
  });
  beforeEach(async () => {
    await resetDatabase();
  });

  const written = (action: string) => prisma.auditLog.findMany({ where: { action } });

  it("AC1: writes a declared action, and GET /admin/audit-logs?action= finds it", async () => {
    await runInComposition(composition, () =>
      recordAudit({
        action: PROBE_POKED.key,
        targetType: "probe_thing",
        targetId: "thing-1",
        metadata: { times: 2 },
      }),
    );
    const rows = await written(PROBE_POKED.key);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ targetType: "probe_thing", targetId: "thing-1" });

    const operator = await asDeveloper(app);
    const res = await app.inject({
      method: "GET",
      url: `/admin/audit-logs?action=${PROBE_POKED.key}`,
      headers: { cookie: operator.cookie },
    });
    expect(res.statusCode).toBe(200);
    const logs = res.json().logs as { action: string; targetId: string }[];
    expect(logs.map((log) => [log.action, log.targetId])).toEqual([[PROBE_POKED.key, "thing-1"]]);
  });

  it("AC1: an undeclared action is refused and logged, and never throws into the caller", async () => {
    const error = vi.fn();
    const undeclared = "probe_audit.thing.undeclared" as DeclaredAuditActionKey;
    await expect(
      runInComposition(composition, () =>
        recordAudit({ action: undeclared, targetType: "probe_thing" }, { error } as never),
      ),
    ).resolves.toBeUndefined();
    expect(await written(undeclared)).toEqual([]);
    expect(await prisma.auditLog.count()).toBe(0);
    expect(error).toHaveBeenCalledOnce();
    expect(error.mock.calls[0]![0]).toMatchObject({ action: undeclared });
    expect(String(error.mock.calls[0]![1])).toMatch(/not declared by any composed unit/);

    // And with no logger passed, which is how most callers call it.
    await expect(
      runInComposition(composition, () =>
        recordAudit({ action: undeclared, targetType: "probe_thing" }),
      ),
    ).resolves.toBeUndefined();
    expect(await prisma.auditLog.count()).toBe(0);
  });

  it("AC1: an action its module declared is refused where that module is not composed", async () => {
    const error = vi.fn();
    await runInComposition(compose(), () =>
      recordAudit({ action: PROBE_POKED.key, targetType: "probe_thing" }, { error } as never),
    );
    expect(await written(PROBE_POKED.key)).toEqual([]);
    expect(error).toHaveBeenCalledOnce();
  });

  it("still writes the kernel's own actions and the bulk runner's family beside a module's", async () => {
    await runInComposition(composition, async () => {
      await recordAudit({ action: AuditAction.FeatureEnabled, targetType: "feature" });
      await recordAudit({ action: "bulk.users.sample_touch", targetType: "user" });
    });
    expect(await written(AuditAction.FeatureEnabled)).toHaveLength(1);
    expect(await written("bulk.users.sample_touch")).toHaveLength(1);
  });
});
