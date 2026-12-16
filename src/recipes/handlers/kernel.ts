import { prisma } from "../../database/prisma.js";
import { generatePassword, resolvePasswordPolicy } from "../../services/auth/password-policy.js";
import { getFeature } from "../../services/features/registry.js";
import { restoreFeatureFlag, setFeature } from "../../services/features/feature-flags.service.js";
import { SYSTEM_ACTOR_ID } from "../../services/history/constants.js";
import { isSecretSetting } from "../../services/settings/secret-settings.js";
import { updateSettingForAdmin } from "../../services/settings/settings.service.js";
import {
  changeUserRoleForAdmin,
  createUserForAdmin,
  deleteUserForAdmin,
} from "../../services/user/admin-user.service.js";
import {
  defineRecordSpec,
  defineStepKind,
  fieldsOf,
  type RecordSpec,
  type StepKind,
} from "../define.js";
import { isReservedEmail } from "../guard.js";
import { EVERY_CAPABILITY, without } from "../records.js";
import { assetIdOf, RecipeStepError } from "../refs.js";
import { assertGrantable } from "../role-ceiling.js";
import type { AssetReference } from "../types.js";

/**
 * The kernel's kinds: `setting`, `feature` and `user` (M71 T71.8), and the
 * records of the rows they write, contributed by the kernel's unit as any
 * unit's are (M76 D76.9).
 *
 * A setting and a feature exist before any recipe runs, so their steps CHANGE
 * a row and record what it held; removing the recipe puts that back.
 */

export interface SettingData {
  key: string;
  value: string | number | boolean | null | AssetReference;
}

export interface FeatureData {
  key: string;
  enabled: boolean;
}

export interface UserData {
  email: string;
  phone?: string;
  firstName?: string;
  lastName?: string;
  locale?: string;
  roles?: string[];
}

export const settingKind = defineStepKind<SettingData>({
  kind: "setting",
  schema: {
    description:
      "Sets an existing setting's value. The settings themselves are the instance's reference data; a recipe changes what they hold.",
    type: "object",
    required: ["key", "value"],
    additionalProperties: false,
    properties: {
      key: { $ref: "#/$defs/key" },
      value: {
        anyOf: [
          // The longest text a recipe's other free fields take (D76.9: every
          // string a recipe carries is bounded).
          { type: ["string", "number", "boolean", "null"], maxLength: 5000 },
          {
            description: "An image setting names a placeholder asset by its key.",
            type: "object",
            required: ["asset"],
            additionalProperties: false,
            properties: { asset: { $ref: "#/$defs/key" } },
          },
        ],
      },
    },
  },
  fields: fieldsOf<SettingData>()(["key", "value"]),
  creates: [],
  changes: ["Setting"],
  changesExisting: true,
  async find({ key }) {
    if (isSecretSetting(key)) {
      throw new RecipeStepError(`"${key}" is a secret, which a recipe never sets`);
    }
    const row = await prisma.setting.findUnique({ where: { key }, select: { key: true } });
    if (!row) throw new RecipeStepError(`no setting "${key}"`);
    return { model: "Setting", id: key };
  },
  async apply({ key, value }, context) {
    const before = await prisma.setting.findUnique({ where: { key }, select: { value: true } });
    context.changed("Setting", key, before?.value ?? null);
    // An image setting holds a bare asset id (`setting-value.ts`, D14).
    const stored =
      value !== null && typeof value === "object" ? await assetIdOf(value.asset) : value;
    await updateSettingForAdmin(key, { value: stored }, EVERY_CAPABILITY, null);
  },
});

export const featureKind = defineStepKind<FeatureData>({
  kind: "feature",
  schema: {
    description: "Turns an optional feature on or off.",
    type: "object",
    required: ["key", "enabled"],
    additionalProperties: false,
    properties: {
      key: { type: "string", pattern: "^[a-z][a-z0-9_.-]*$", maxLength: 80 },
      enabled: { type: "boolean" },
    },
  },
  fields: fieldsOf<FeatureData>()(["key", "enabled"]),
  creates: [],
  changes: ["FeatureFlag"],
  changesExisting: true,
  find({ key }) {
    if (!getFeature(key)) return Promise.reject(new RecipeStepError(`no feature "${key}"`));
    return Promise.resolve({ model: "FeatureFlag", id: key });
  },
  async apply({ key, enabled }, context) {
    // What is put back is the row as it was stored, `null` where there was
    // none: the effective state would pin the default as a row (#1327).
    const stored = await prisma.featureFlag.findUnique({
      where: { key },
      select: { enabled: true },
    });
    context.changed("FeatureFlag", key, stored?.enabled ?? null);
    await setFeature(key, enabled, { id: SYSTEM_ACTOR_ID });
  },
});

export const userKind = defineStepKind<UserData>({
  kind: "user",
  schema: {
    description:
      "A demonstration account. Only in a demo recipe; its password is generated, never written here.",
    type: "object",
    required: ["email"],
    additionalProperties: false,
    properties: {
      email: { type: "string", format: "email", maxLength: 254 },
      phone: {
        description: "E.164. For an instance that requires one of every account.",
        type: "string",
        maxLength: 16,
        pattern: "^\\+[1-9]\\d{6,14}$",
      },
      firstName: { type: "string", maxLength: 100 },
      lastName: { type: "string", maxLength: 100 },
      locale: { $ref: "#/$defs/locale" },
      roles: {
        description:
          "System roles below super_admin, by key: a recipe makes demonstration staff, never someone who can grant roles. None: a customer.",
        type: "array",
        maxItems: 10,
        uniqueItems: true,
        items: { $ref: "#/$defs/key" },
      },
    },
  },
  fields: fieldsOf<UserData>()(["email", "phone", "firstName", "lastName", "locale", "roles"]),
  creates: ["User"],
  changes: [],
  demoOnly: "creates a user",
  async find({ email, roles }) {
    // 🔒 The address first: a demo account that could receive mail is the
    // thing this kind must never make (AC7).
    if (!isReservedEmail(email)) {
      throw new RecipeStepError(
        `"${email}" can receive mail; a recipe's account uses a reserved domain such as example.test`,
      );
    }
    await assertGrantable(roles ?? []);
    const row = await prisma.user.findUnique({
      where: { email: email.trim().toLowerCase() },
      select: { id: true },
    });
    return row ? { model: "User", id: row.id } : null;
  },
  async apply({ email, phone, firstName, lastName, locale, roles }, context) {
    // The address is vouched for, since nobody can receive it: no
    // verification link, so no base URL.
    const created = await createUserForAdmin(
      {
        email,
        phone: phone ?? null,
        firstName: firstName ?? null,
        lastName: lastName ?? null,
        locale,
        emailVerified: true,
      },
      "",
    );
    context.created("User", created.id);
    if (!roles || roles.length === 0) return;

    // Staff sign in with a password, so one is generated, handed back once,
    // and never written anywhere but the hash.
    const password = generatePassword(await resolvePasswordPolicy());
    await changeUserRoleForAdmin(created.id, { role: "ADMIN", password }, SYSTEM_ACTOR_ID);
    // The system has no rank to grant from, so this is not `setUserRoles`:
    // the engine grants below the recipe's ceiling, to the account this step
    // made, and holds the grant so that nothing a request reaches can.
    await context.grantSystemRoles(created.id, roles);
    // A recipe names its staff by email, so the account has the one it was given.
    context.credential(created.email ?? "", password);
  },
});

export const KERNEL_RECIPE_KINDS: readonly StepKind[] = [settingKind, featureKind, userKind];

/** How removal reads back and takes back the kernel's rows (M71 T71.8). */
export const KERNEL_RECIPE_RECORDS: readonly RecordSpec[] = [
  defineRecordSpec({
    model: "Setting",
    snapshot: async (key) =>
      without(await prisma.setting.findUnique({ where: { key }, select: { value: true } })),
    restore: async (key, previous) => {
      await updateSettingForAdmin(key, { value: previous }, EVERY_CAPABILITY, null);
    },
  }),
  defineRecordSpec({
    model: "FeatureFlag",
    snapshot: async (key) =>
      without(await prisma.featureFlag.findUnique({ where: { key }, select: { enabled: true } })),
    restore: async (key, previous) => {
      await restoreFeatureFlag(key, typeof previous === "boolean" ? previous : null, {
        id: SYSTEM_ACTOR_ID,
      });
    },
  }),
  defineRecordSpec({
    model: "User",
    snapshot: async (id) => {
      const row = await prisma.user.findUnique({ where: { id } });
      if (!row || row.deletedAt) return null;
      // Signing in is not editing the account.
      return without(row, ["lastLoginAt", "twoFactorLastStep"]);
    },
    remove: (id) => deleteUserForAdmin(id, SYSTEM_ACTOR_ID),
  }),
];
