/**
 * An audience a broadcast can be sent to (M81 T81.17).
 *
 * A broadcast is one message to many accounts, and "which accounts" is not the
 * engine's to know: every account, the accounts known at a messenger, the
 * people who bought in the last thirty days. Each is a contribution to the
 * `broadcastAudiences` slot. The kernel contributes the first two; a module
 * contributes its own, and nothing of the kernel is edited.
 *
 * An audience answers ACCOUNT IDS and nothing else. Whether a person may be
 * written to (their preferences, their consent, whether the channel reaches
 * them) is the engine's question, asked of every id on every page, so an
 * audience cannot widen who is reached by being careless.
 *
 * It answers them BY CURSOR, in an order that does not change while it is
 * read (its own key, ascending): the fan-out keeps the cursor of the last page
 * it finished, and a worker restarted in the middle resumes there. An offset
 * is refused by the shape: a row deleted behind an offset moves everybody
 * after it one place forward, and one person is then never reached
 * (use-the-index-luke.com/no-offset).
 */

/** One page of an audience: the accounts, and where the next page starts. */
export interface BroadcastAudiencePage {
  readonly userIds: readonly string[];
  /** What to pass for the next page; null when this was the last. */
  readonly cursor: string | null;
}

/** One value an audience's parameter can take. */
export interface BroadcastAudienceParamOption {
  readonly value: string;
  readonly label: string;
  /** The message `label` came from. */
  readonly labelKey?: string;
}

export interface BroadcastAudience<P = Record<string, unknown>> {
  /** The kernel's are bare words (`all_users`); a module's is `<unit>.<name>`. */
  readonly key: string;
  /** The name an operator picks it by, in English: shown where `labelKey` has no message. */
  readonly label: string;
  /** The message that names it in the reader's language, in the declaring unit's namespace. */
  readonly labelKey?: string;
  /** Who is in it, in a sentence an operator decides by. */
  readonly description: string;
  /** The message `description` is read from in the reader's language. */
  readonly descriptionKey?: string;
  /**
   * Check what an operator gave and answer it as it is stored. Throws a
   * {@link BroadcastAudienceParamsError} naming the field. Omitted: the
   * audience takes none, and any that is given is refused.
   */
  readonly params?: (given: unknown) => P;
  /**
   * The values a parameter can take, for one that takes one of a list: keyed
   * by the parameter's name, each value with the name an operator picks it by,
   * in the language asked for. The list of broadcasts answers them beside the
   * audience, so a form offers a choice and not a free text. A parameter left
   * out here is described by `description` alone.
   */
  readonly paramOptions?: (
    locale: string,
  ) => Readonly<Record<string, readonly BroadcastAudienceParamOption[]>>;
  /** How many accounts it holds now. An estimate of the send, never its count. */
  readonly count: (params: P) => Promise<number>;
  /**
   * Up to `limit` account ids after `cursor` (null: from the start), in an
   * order that is stable between calls.
   */
  readonly page: (
    params: P,
    cursor: string | null,
    limit: number,
  ) => Promise<BroadcastAudiencePage>;
}

/**
 * An audience as the slot holds it: {@link BroadcastAudience} with its
 * parameters' type forgotten. The engine hands `count` and `page` what
 * `params` answered and nothing else, which is what makes forgetting it safe.
 */
export type DeclaredBroadcastAudience = BroadcastAudience<unknown>;

/**
 * What an audience says of parameters it does not accept: the end of "The
 * audience … does not accept these parameters: …", with no full stop.
 */
export class BroadcastAudienceParamsError extends Error {
  constructor(
    /** The parameter at fault, as the operator named it. */
    readonly field: string,
    /** The reason in English: what is shown where `reason` is not given. */
    message: string,
    /**
     * The same as a message of the declaring unit's catalogue, with its values,
     * so that an operator reads it in their own language.
     */
    readonly reason?: {
      readonly key: string;
      readonly params?: Readonly<Record<string, string | number>>;
    },
  ) {
    super(message);
    this.name = "BroadcastAudienceParamsError";
  }
}

const KERNEL_KEY = /^[a-z][a-z0-9_]*$/;
const MODULE_KEY = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;

/** The unit a module's audience is keyed for, or null for a bare (kernel) key. */
export const broadcastAudienceUnit = (key: string): string | null =>
  key.includes(".") ? key.slice(0, key.indexOf(".")) : null;

export function assertBroadcastAudience(audience: DeclaredBroadcastAudience): void {
  const name = `Broadcast audience "${String(audience?.key)}"`;
  const key = audience?.key;
  if (
    typeof key !== "string" ||
    key.length > 80 ||
    !(KERNEL_KEY.test(key) || MODULE_KEY.test(key))
  ) {
    throw new Error(
      `${name}: an audience is keyed in lower case, digits and underscores: a bare word for ` +
        "the kernel's, `<unit>.<name>` for a module's, as commerce.bought_recently.",
    );
  }
  if (typeof audience.label !== "string" || audience.label.trim() === "") {
    throw new Error(`${name}: it must have a label, the name an operator picks it by.`);
  }
  if (typeof audience.description !== "string" || audience.description.trim() === "") {
    throw new Error(
      `${name}: it must have a description. An operator sends to an audience by reading who ` +
        "is in it.",
    );
  }
  if (audience.params !== undefined && typeof audience.params !== "function") {
    throw new Error(`${name}: \`params\` is a function that checks what an operator gave.`);
  }
  if (audience.paramOptions !== undefined && typeof audience.paramOptions !== "function") {
    throw new Error(`${name}: \`paramOptions\` is a function that answers a parameter's values.`);
  }
  if (typeof audience.count !== "function" || typeof audience.page !== "function") {
    throw new Error(
      `${name}: it must answer \`count(params)\` and \`page(params, cursor, limit)\`. The ` +
        "fan-out reads it by cursor and never all at once.",
    );
  }
}

/**
 * Declare an audience. Which unit the key names, and that no other declares
 * it, is checked where the units are composed.
 */
export function defineBroadcastAudience<P = Record<string, unknown>>(
  audience: BroadcastAudience<P>,
): DeclaredBroadcastAudience {
  const declared = Object.freeze({ ...audience }) as unknown as DeclaredBroadcastAudience;
  assertBroadcastAudience(declared);
  return declared;
}
