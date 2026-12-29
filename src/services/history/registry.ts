import type { Capability } from "../authz/capabilities.js";
import { governed } from "../../data/models/govern.js";
import type { OwnedModel } from "../../data/models/define.js";
import { fromKnownModels } from "../../data/models/known.js";
import { HistoryTargetType, type HistoryTargetTypeValue } from "./constants.js";
import { isSecretSetting } from "../settings/secret-settings.js";

/**
 * Which models carry a change history, and what may be recorded about them
 * (M37 T37.1, D37.1).
 *
 * Tracking is OPT-IN. That is the decision this file exists to make
 * enforceable: a capture hook that records every write is how a history table
 * becomes the largest and least useful table in the system, and an endpoint
 * added next year must not acquire a history nobody chose to give it.
 *
 * ## Six models, and why adding a seventh is the cheap direction
 *
 * `User`, `Order`, `Entry`, `RoleAssignment`, `RoleCapability` and `Setting`.
 * Nothing else, until somebody asks for it by name. The surveyed designs agree
 * there is no universal rule — you track data whose alteration has to be
 * answerable, and which data that is, is a property of the product. What makes
 * a small set the safe starting point is the direction of the mistake: adding a
 * model later is one entry in this file, and removing one after it has grown
 * the largest table in the system is a migration over millions of rows.
 *
 * ## The shape is `personal-data.ts` / `scoped-tables.ts`, deliberately
 *
 * An entry is a decision on the record, with the reason beside it, and a test
 * patrols the edges. `test/unit/history-registry.test.ts` refuses an entry
 * naming a model the schema does not have, and refuses a tracked model that has
 * not answered the two meta-questions D37.1 attaches to tracking: how long does
 * it live (a retention class, T37.5a), and may its values be read back
 * (a sensitivity declaration per field, T37.1c).
 */

/**
 * What a tracked model is called on the wire and in `change_records.target_type`.
 *
 * Lower snake case, matching `AuditTargetType`'s vocabulary rather than
 * inventing a second one: an operator reading an audit entry and a history
 * entry about the same record should not have to learn that one says `user` and
 * the other says `User`.
 */
/**
 * How much of a field's change may be read back (M37 T37.1c).
 *
 * The default is `changed`, and the default being the CLOSED one is the whole
 * control. This milestone deliberately reverses a standing decision — the audit
 * log was built to hold ids and never values — so a permissive default would
 * turn every field added from now on into a new disclosure surface that nobody
 * chose.
 */
export type FieldSensitivity =
  /** The before and after values are recorded. */
  | "values"
  /** The field is recorded as having changed, with no values. The default. */
  | "changed";

export interface TrackedModelDefinition {
  /** The Prisma model, so the registry can be checked against the schema. */
  readonly model: string;
  /**
   * The capability required to read this target's history.
   *
   * Per target type, and that is the point (T37.1c AC3): reading an order's
   * history is not implied by reading a content entry's. A single
   * `history:read` capability would have made the history a way around every
   * other gate in the system.
   */
  readonly capability: Capability;
  /** Why this model is tracked. Required — an untracked model needs no defence; a tracked one does. */
  readonly reason: string;
  /**
   * The columns captured, and how much of each may be read back.
   *
   * A column absent from this map is not tracked at all. Listing is the opt-in:
   * capturing every column of a tracked model would put a search vector, a
   * token hash and a soft-delete flag in the history beside the three fields
   * anybody actually asks about.
   */
  readonly fields: Readonly<Record<string, FieldSensitivity>>;
  /**
   * Columns whose value must NEVER reach a history row, with the reason.
   *
   * Not the same as "absent from `fields`", and the difference is deliberate.
   * Absent means nobody has asked for it yet; listed here means recording it
   * would be a disclosure, and the capture strips these defensively even if a
   * later edit adds one to `fields` by mistake. `test/integration/*` asserts one
   * negative per entry (AC4) — a history that records a password-hash change
   * INCLUDING the hash is a new place the most dangerous column in the database
   * lives.
   */
  readonly excluded: Readonly<Record<string, string>>;
  /**
   * The row's address in `change_records.target_id`.
   *
   * Two of the six tracked models have a COMPOSITE primary key and no `id`
   * column at all — a role assignment is (user, role), a role capability is
   * (role, capability). Assuming `row.id` would have silently recorded
   * `undefined` for both, which is exactly the half of the grant path this
   * milestone exists to make answerable.
   */
  readonly identify: (row: Record<string, unknown>) => string;
  /**
   * Fields whose values this ROW may not keep, though the model's may (F-038).
   *
   * Sensitivity is per model; a secret is per row. A setting's `value` is the
   * whole point of tracking settings, and for the few keys that hold a
   * credential it is the one thing the history must not hold: recorded as
   * typed before values were encrypted, and as an envelope after, which a
   * restore would put back over a rotation. Named fields are captured as
   * "changed, and no values", as a `"changed"` sensitivity is.
   */
  readonly withheldFor?: (row: Record<string, unknown>) => readonly string[];
  /**
   * Which of these targets may a caller acting in this organisation see?
   * (F-037)
   *
   * Declared by the module that owns the model, because only it may read its
   * tables, and only it knows how its rows belong to an organisation (an order
   * carries one; a claim item is reached through its claim's order). A module
   * model without it shows its history to nobody: a tracked model that forgot
   * to say fails closed, not open.
   */
  readonly visibleAmong?: (ids: readonly string[], organizationId: string) => Promise<string[]>;
  /**
   * May a recorded value be put back (T37.1d)?
   *
   * Default no, and each `false` says why. Restoring a value that a later
   * change depended on can violate an invariant nothing in the history layer
   * can see, so this is a per-model decision rather than a capability of the
   * mechanism.
   */
  readonly restorable: boolean;
  /** Why not, when `restorable` is false. Required — "no" without a reason reads as an oversight. */
  readonly notRestorableBecause?: string;
}

/** The kernel's tracked models. A module's are declared in its tree (`src/modules/<id>/models.ts`, M72 T72.7). */
const KERNEL_TRACKED_MODELS = {
  [HistoryTargetType.User]: {
    model: "User",
    capability: "users:manage",
    reason:
      "an account is the record a person disputes. A customer changing their own address left no trace at all before this, so 'who changed my delivery address' had no answer — not even a wrong one.",
    // Almost nothing here records its VALUES, and that is not timidity — it is
    // what makes `ChangeRecord`'s `erase: "retain"` honest. An erasure scrubs
    // these columns on the account row, and a history row that kept the old
    // value would be the copy the erasure missed. `personal-data.ts` names the
    // scrubbed columns and `history-registry.test.ts` cross-references them, so
    // widening one of these to `values` fails a test rather than a review.
    fields: {
      email: "changed",
      pendingEmail: "changed",
      firstName: "changed",
      lastName: "changed",
      phone: "changed",
      username: "changed",
      panelLocale: "changed",
      marketingConsent: "changed",
      // Not scrubbed by an erasure — a language preference on a row that names
      // nobody identifies nobody — so the values are safe to keep and are the
      // ones support actually asks about.
      locale: "values",
      status: "values",
      role: "values",
    },
    restorable: false,
    notRestorableBecause:
      "almost every tracked column on an account is recorded WITHOUT its values, so there is " +
      "nothing to put back; and the two that are — status and role — are exactly the pair whose " +
      "restore would be a privilege change made without passing the guards that govern one.",
    excluded: {
      passwordHash:
        "the most dangerous column in the database. A history that recorded a password change including the hash would be a second copy of it, in a table with a different read gate.",
      twoFactorSecret:
        "the seed that mints valid codes. Holding it twice doubles the places it can leak from.",
      twoFactorPendingSecret:
        "the same seed, mid-enrolment. It is a working secret from the moment it is generated, so it is no safer to copy than the confirmed one.",
      emailVerificationTokenHash: "a live credential for taking over the address.",
      pendingEmailTokenHash:
        "a live credential for MOVING the address, which is the recovery channel.",
    },
    identify: (row) => String(row.id),
  },
  [HistoryTargetType.RoleAssignment]: {
    model: "RoleAssignment",
    capability: "users:manage",
    reason:
      "who holds what. The grant path is the attack surface of the whole authorisation model (M33 T33.1d), and 'when did this account become an administrator' must be answerable from rows rather than from memory.",
    restorable: false,
    notRestorableBecause:
      "re-granting has to pass the four guards on the grant path — you cannot grant what you do " +
      "not hold, you cannot act on a role at or above your own, system roles are immutable, and " +
      "the instance must keep an administrator. A generic 'put it back' would walk around all " +
      "four, which would make restore the easiest privilege escalation in the system.",
    fields: { roleId: "values", userId: "values", expiresAt: "values" },
    excluded: {},
    // Composite key: (user, role). There is no `id` column to read.
    identify: (row) => `${String(row.userId)}:${String(row.roleId)}`,
  },
  [HistoryTargetType.RoleCapability]: {
    model: "RoleCapability",
    capability: "users:manage",
    reason: "what a role may do — the other half of the grant path.",
    restorable: false,
    notRestorableBecause:
      "the other half of the grant path — see `role_assignment`. Putting a capability back on a " +
      "role is a privilege change, and it has to pass the same four guards as granting one.",
    fields: { roleId: "values", capability: "values", scope: "values" },
    // F-305: the scope is the half of a grant that says how far it reaches, so
    // `@own` to unscoped is the most important widening there is, and a history
    // without it showed no change at all.
    excluded: {},
    identify: (row) => `${String(row.roleId)}:${String(row.capability)}`,
  },
  [HistoryTargetType.Setting]: {
    model: "Setting",
    capability: "settings:manage",
    reason:
      "instance configuration. A setting changed quietly is the classic cause of an outage nobody can explain, and the audit log records that a setting was updated without recording to WHAT.",
    // `value` in full is the entire point of tracking settings: the audit log
    // already records THAT a setting was updated, and the question nobody could
    // answer was what it used to be.
    // The one restorable model at launch, and the one the feature is FOR: a
    // setting changed by mistake is the case where "put it back" is both safe
    // and the obvious thing to want.
    restorable: true,
    fields: { value: "values", group: "values", label: "values", isPublic: "values" },
    excluded: {
      config:
        "per-type extras (SELECT options, accept lists). It is the field's SHAPE rather than its value, and it changes when a developer edits a definition rather than when an operator changes a setting.",
    },
    // A setting's primary key is its `key`; it has no `id`.
    identify: (row) => String(row.key),
    // A credential's value is never kept, in clear or in its envelope (F-038).
    withheldFor: (row) => (isSecretSetting(String(row.key)) ? ["value"] : []),
  },
  [HistoryTargetType.MessageOverride]: {
    model: "MessageOverride",
    capability: "messages:manage",
    reason:
      "an operator's words in front of every customer (#20 D14, ADR D-012 C). An override changed by mistake is the case for 'what did it say before', and putting the earlier text back is the history restore.",
    // A message is a leaf: restoring one breaks no invariant elsewhere, and the
    // restore goes through the owning service, so the key, the placeholders and
    // the markup rule are asked again as they stand now.
    restorable: true,
    fields: { message: "values" },
    excluded: {},
    // Addressed by locale and key, not by id: a revert deletes the row, and the
    // text written again later is the same message's history, not a new one.
    identify: (row) => `${String(row.locale)}:${String(row.key)}`,
  },
  [HistoryTargetType.Address]: {
    model: "Address",
    capability: "users:manage",
    reason:
      "where a person's parcels go. A changed delivery address is the first step of a diverted order, so 'who changed my delivery address' has to have an answer; the account's own history does not hold it, because the address is a row of its own.",
    // Changed, never the values: an erasure DELETES the address, and a history
    // row that kept the street would be the copy the erasure missed. The flag
    // is not personal and is what 'which one was the default' asks.
    fields: {
      label: "changed",
      firstName: "changed",
      lastName: "changed",
      company: "changed",
      address1: "changed",
      address2: "changed",
      city: "changed",
      province: "changed",
      zip: "changed",
      countryCode: "changed",
      phone: "changed",
      secondPhone: "changed",
      latitude: "changed",
      longitude: "changed",
      userPhoneId: "changed",
      divisionId: "changed",
      isDefault: "values",
    },
    restorable: false,
    notRestorableBecause:
      "almost every tracked column of an address is recorded WITHOUT its values, so there is nothing to put back.",
    excluded: {},
    identify: (row) => String(row.id),
  },
} as const satisfies Record<string, TrackedModelDefinition>;

/** A tracked model's key — the value stored in `change_records.target_type`. */
export type TrackedType = HistoryTargetTypeValue;

/**
 * The tracked models: the kernel's, and the `history` of each model `owned`
 * declares, keyed by its target type. Refuses a type tracked twice, and a
 * tracked type outside the vocabulary `change_records.target_type` can be
 * read back as. Pure, so the composition checks the units it composes with it
 * (M76 D76.4).
 */
export function buildTrackedModels(
  owned: readonly OwnedModel[],
): Readonly<Record<TrackedType, TrackedModelDefinition>> {
  const tracked = governed<TrackedModelDefinition>(
    "history",
    KERNEL_TRACKED_MODELS,
    owned,
    (declaration) => {
      if (!declaration.history) return undefined;
      const { type: _type, ...definition } = declaration.history;
      return definition;
    },
    (declaration) => declaration.history!.type,
  );
  const vocabulary = new Set<string>(Object.values(HistoryTargetType));
  const unnamed = Object.keys(tracked).filter((type) => !vocabulary.has(type));
  if (unnamed.length) {
    throw new Error(
      `A tracked model outside the history vocabulary: ${JSON.stringify(unnamed)}. ` +
        "`change_records.target_type` could not be read back as it.",
    );
  }
  return tracked;
}

/**
 * The vocabulary and the registry name the same set: a target type nobody
 * tracks is a token no change record can carry. Held over every unit the
 * process knows, which is every unit whose tables exist; a composition of
 * some of them tracks some of the vocabulary, which is not a mistake.
 */
function assertVocabularyTracked(tracked: Readonly<Record<string, TrackedModelDefinition>>): void {
  const untracked = Object.values(HistoryTargetType).filter((type) => !(type in tracked));
  if (untracked.length) {
    throw new Error(
      `The history vocabulary and its registry disagree: untracked ${JSON.stringify(untracked)}.`,
    );
  }
}

/**
 * Every tracked model: the kernel's, and each module's `history` the
 * composition knows, keyed by its target type, enabled or not (M72 T72.7, M76
 * D76.4). A disabled module's rows keep their history, and it stays readable
 * to whoever may read it.
 */
export const trackedModels = fromKnownModels((owned) => {
  const tracked = buildTrackedModels(owned);
  assertVocabularyTracked(tracked);
  return tracked;
});

/** Every tracked target type. */
export function trackedTypes(): readonly TrackedType[] {
  return Object.keys(trackedModels()) as TrackedType[];
}

export function isTrackedType(value: string): value is TrackedType {
  return Object.prototype.hasOwnProperty.call(trackedModels(), value);
}

/** The definition for a tracked type, or undefined when it is not tracked. */
export function trackedModel(type: string): TrackedModelDefinition | undefined {
  return isTrackedType(type) ? trackedModels()[type] : undefined;
}
