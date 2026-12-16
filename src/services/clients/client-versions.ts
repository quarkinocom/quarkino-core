import { resolveSettingValues } from "../settings/setting-resolution.js";

/**
 * Which versions of an installed client this instance still serves (M80
 * T80.12).
 *
 * A web page is redeployed with the server; an installed app is not. When the
 * API changes in a way an old build cannot follow, the server needs a way to
 * say "update first" that the build understands, and the operator needs a
 * place to say from which version on.
 *
 * That place is one setting, `client_versions`: a line per client,
 *
 *     <client id> <minimum version> <recommended version> <store URL>
 *
 * with `-` where there is none. A client names itself in `X-Client-Id` and its
 * version in `X-Client-Version`; the ids are the project's own (`android`,
 * `ios`, a partner's kiosk), which is why they are data and not a list here.
 */

export const CLIENT_VERSIONS_KEY = "client_versions";
export const MAINTENANCE_MESSAGE_KEY = "maintenance_message";

export const CLIENT_ID_HEADER = "x-client-id";
export const CLIENT_VERSION_HEADER = "x-client-version";

export interface ClientPolicy {
  /** Below this the client is refused. `null`: every version is served. */
  minimumVersion: string | null;
  /** Below this the client may suggest an update. Never enforced. */
  recommendedVersion: string | null;
  /** Where a person gets the newer build. */
  storeUrl: string | null;
}

const CLIENT_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/;
/** SemVer's core, an optional pre-release, and build metadata that is read and dropped. */
const VERSION =
  /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const VERSION_MAX_CHARS = 64;

export interface ClientVersion {
  core: readonly [number, number, number];
  /** Pre-release identifiers; empty for a release. */
  pre: readonly string[];
}

/** A client id as a header or a setting names it, or nothing when it is not one. */
export function parseClientId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const id = raw.trim().toLowerCase();
  return CLIENT_ID.test(id) ? id : null;
}

/** A SemVer version, or nothing when the text is not one. Build metadata is ignored. */
export function parseClientVersion(raw: unknown): ClientVersion | null {
  if (typeof raw !== "string" || raw.length > VERSION_MAX_CHARS) return null;
  const match = VERSION.exec(raw.trim());
  if (!match) return null;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] ? match[4].split(".") : [],
  };
}

/** SemVer precedence (§11): negative when `a` is the older. */
export function compareClientVersions(a: ClientVersion, b: ClientVersion): number {
  for (let i = 0; i < 3; i += 1) {
    if (a.core[i] !== b.core[i]) return a.core[i]! - b.core[i]!;
  }
  // A release is newer than any pre-release of it.
  if (a.pre.length === 0 || b.pre.length === 0) return b.pre.length - a.pre.length;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i += 1) {
    const x = a.pre[i];
    const y = b.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const numeric = [/^\d+$/.test(x), /^\d+$/.test(y)];
    if (numeric[0] && numeric[1]) return Number(x) - Number(y);
    if (numeric[0] !== numeric[1]) return numeric[0] ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

export interface ClientVersionsProblem {
  line: number;
  problem: string;
}

const NONE = "-";

/**
 * Read the setting's text. A line that cannot be read is reported and adds no
 * policy: a typo must never be the reason every user of an app is locked out,
 * so what cannot be understood is not enforced.
 */
export function parseClientVersions(text: unknown): {
  policies: Map<string, ClientPolicy>;
  problems: ClientVersionsProblem[];
} {
  const policies = new Map<string, ClientPolicy>();
  const problems: ClientVersionsProblem[] = [];
  if (typeof text !== "string") return { policies, problems };

  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const fail = (problem: string) => problems.push({ line: index + 1, problem });
    const [idText, minimum = NONE, recommended = NONE, store = NONE, ...rest] = line.split(/\s+/);
    const id = parseClientId(idText);
    if (!id) {
      fail("the client id is 1 to 32 of a-z, 0-9, `-` and `_`");
      continue;
    }
    if (rest.length > 0) {
      fail("a line has four fields: id, minimum, recommended, store URL");
      continue;
    }
    if (policies.has(id)) {
      fail(`"${id}" is named on an earlier line`);
      continue;
    }
    const version = (value: string, name: string): string | null | undefined => {
      if (value === NONE) return null;
      if (parseClientVersion(value)) return value;
      fail(`the ${name} version is not a version such as 1.4.0`);
      return undefined;
    };
    const minimumVersion = version(minimum, "minimum");
    const recommendedVersion = version(recommended, "recommended");
    if (minimumVersion === undefined || recommendedVersion === undefined) continue;
    if (store !== NONE && !/^https?:\/\/\S+$/.test(store)) {
      fail("the store URL begins with http:// or https://");
      continue;
    }
    policies.set(id, {
      minimumVersion,
      recommendedVersion,
      storeUrl: store === NONE ? null : store,
    });
  }
  return { policies, problems };
}

interface Loaded {
  at: number;
  policies: Map<string, ClientPolicy>;
  maintenance: string | null;
}

/** How long a process trusts what it read. The write busts its own process at once. */
export const CLIENT_VERSIONS_TTL_MS = 30_000;
let loaded: Loaded | undefined;

async function load(): Promise<Loaded> {
  const now = Date.now();
  if (loaded && now - loaded.at < CLIENT_VERSIONS_TTL_MS) return loaded;
  const values = await resolveSettingValues([CLIENT_VERSIONS_KEY, MAINTENANCE_MESSAGE_KEY]);
  const message = values.get(MAINTENANCE_MESSAGE_KEY);
  loaded = {
    at: now,
    policies: parseClientVersions(values.get(CLIENT_VERSIONS_KEY)).policies,
    maintenance: typeof message === "string" && message.trim() !== "" ? message.trim() : null,
  };
  return loaded;
}

/** Forget what was read: a write to the `clients` group, and a test's reset. */
export function bustClientVersions(): void {
  loaded = undefined;
}

/** What the instance says about one client, or nothing when it names none. */
export async function clientPolicyFor(clientId: string): Promise<ClientPolicy | null> {
  return (await load()).policies.get(clientId) ?? null;
}

/** The notice an operator set for every client, or nothing. */
export async function maintenanceMessage(): Promise<string | null> {
  return (await load()).maintenance;
}

/**
 * Whether a request that names itself is too old to be served. Anything that
 * cannot be read (no headers, an id the instance does not name, a version that
 * is not one) is served: this gate refuses on a fact, never on a doubt.
 */
export async function upgradeRequiredFor(headers: {
  clientId: unknown;
  clientVersion: unknown;
}): Promise<{ minimumVersion: string; storeUrl: string | null } | null> {
  const id = parseClientId(headers.clientId);
  const version = parseClientVersion(headers.clientVersion);
  if (!id || !version) return null;
  const policy = await clientPolicyFor(id);
  if (!policy?.minimumVersion) return null;
  const minimum = parseClientVersion(policy.minimumVersion);
  if (!minimum || compareClientVersions(version, minimum) >= 0) return null;
  return { minimumVersion: policy.minimumVersion, storeUrl: policy.storeUrl };
}
