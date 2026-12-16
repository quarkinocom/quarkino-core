import { defineDomainEvent } from "../../../services/events/define.js";

/**
 * The facts the kernel states (M76 T76.3). Part of the kernel's public entry: a
 * module imports an event from here to type its handler, and nothing else.
 */

export interface UserRegisteredPayload {
  readonly userId: string;
}

/**
 * A customer account was created at a sign-in door, by a code or by Google.
 * Written with the account's row, so it is stated once per account, and never
 * for an account an operator created in the back office.
 *
 * Not what gives the account its wallets: that is `ProvisionAccount`, which
 * runs before the door answers (D76.10, D76.11).
 */
export const USER_REGISTERED = defineDomainEvent<UserRegisteredPayload>({
  key: "kernel.user.registered",
  since: "1.0.0",
  contractTest: "test/integration/domain-event-emitters.test.ts",
  description: "A customer account was created at a sign-in door.",
  schema: {
    type: "object",
    required: ["userId"],
    additionalProperties: false,
    properties: { userId: { type: "string", minLength: 1, maxLength: 64 } },
  },
});

export interface UserAbsorbedPayload {
  /** The account that was absorbed: a tombstone by the time this is delivered. */
  readonly fromUserId: string;
  /** The surviving account, which holds what moved. */
  readonly intoUserId: string;
}

/**
 * Two accounts became one (M81 T81.12, D81.10). Written with the merge, so it
 * is stated once per merge and only for one that committed.
 *
 * For what a module does afterwards and OUTSIDE the merge: a cache keyed by
 * the absorbed account, a message to the person. What must be true when the
 * merge commits (a balance, a row that names the account) is a merge step
 * (`accountMergeSteps`), which runs inside it.
 */
export const USER_ABSORBED = defineDomainEvent<UserAbsorbedPayload>({
  key: "kernel.user.absorbed",
  since: "2.0.0",
  contractTest: "test/integration/account-merge.test.ts",
  description: "One account was absorbed into another, which now holds what was the person's.",
  schema: {
    type: "object",
    required: ["fromUserId", "intoUserId"],
    additionalProperties: false,
    properties: {
      fromUserId: { type: "string", minLength: 1, maxLength: 64 },
      intoUserId: { type: "string", minLength: 1, maxLength: 64 },
    },
  },
});
