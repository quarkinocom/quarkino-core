import { ROOT_ORGANIZATION_ID } from "../organization/constants.js";
import type { Viewer } from "../authz/visibility.js";
import { BadRequestError } from "../../utils/app-error.js";
import type {} from "../../generated/prisma/enums.js";
import { type CapabilitySet } from "../authz/capabilities.js";
import { getFeatureStates } from "../features/feature-flags.service.js";
import { resolveMessage } from "../../i18n/message-catalog.js";
import { providersForCapabilities } from "./registry.js";
import type { AdminSearchContext, AdminSearchGroup, AdminSearchResponse } from "./types.js";

const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 20;

/** Who is searching, and in which language (#182 C13). */
export interface AdminSearcher {
  userId: string;
  locale: string;
}

export interface AdminSearchParams {
  q?: string;
  types?: string;
  limit?: number;
}

/** Parse `?types=a,b,c` into a clean key set, or null when unset/empty. */
function parseTypes(types: string | undefined): Set<string> | null {
  if (!types) return null;
  const keys = types
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return keys.length > 0 ? new Set(keys) : null;
}

/**
 * Runs the capability-allowed search providers for `q` in parallel and groups
 * the hits. Fail-soft: a provider that throws is skipped (its group is dropped),
 * never failing the whole search. An empty/whitespace `q` is a 400 — never a
 * match-everything scan.
 */
export async function adminSearch(
  params: AdminSearchParams,
  capabilities: CapabilitySet,
  viewer: Viewer,
  organizationId: string,
  searcher: AdminSearcher,
  /** `AdminSearchContext.opensAccounts`: the reader's reach over accounts. */
  opensAccounts = organizationId === ROOT_ORGANIZATION_ID,
): Promise<AdminSearchResponse> {
  const query = (params.q ?? "").trim();
  if (!query) throw new BadRequestError({ messageKey: "search.query_required" });

  const limit = Math.min(
    params.limit && params.limit > 0 ? Math.floor(params.limit) : DEFAULT_LIMIT,
    MAX_LIMIT,
  );
  const typeFilter = parseTypes(params.types);

  const states = await getFeatureStates();
  const providers = providersForCapabilities([...capabilities]).filter(
    (provider) =>
      (!typeFilter || typeFilter.has(provider.key)) &&
      (!provider.feature || states[provider.feature] !== false),
  );

  const ctx: AdminSearchContext = {
    viewer,
    organizationId,
    userId: searcher.userId,
    capabilities,
    locale: searcher.locale,
    opensAccounts,
  };
  const settled = await Promise.allSettled(providers.map((p) => p.run(query, limit, ctx)));

  const groups: AdminSearchGroup[] = [];
  // `total` is summed from the hits the providers actually returned, so it
  // narrows with them — the count cannot disagree with the rows it counts.
  let total = 0;
  settled.forEach((result, i) => {
    const provider = providers[i]!;
    if (result.status !== "fulfilled" || result.value.length === 0) return;
    const label = provider.labelKey
      ? resolveMessage(provider.labelKey, searcher.locale, { fallback: provider.label })
      : provider.label;
    groups.push({ provider: provider.key, label, hits: result.value });
    total += result.value.length;
  });

  return { query, total, groups };
}
