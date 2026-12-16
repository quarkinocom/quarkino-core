/**
 * Merge domain message maps into one per-locale catalog (M27 T27.3), failing
 * fast at boot on a DUPLICATE key across files — a collision would make one
 * domain silently shadow another, so we refuse to start instead. Kept in its own
 * dependency-free module so the per-locale index files and the catalog engine
 * can both import it without a cycle.
 */
export function mergeCatalog(domains: Readonly<Record<string, string>>[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const domain of domains) {
    for (const [key, value] of Object.entries(domain)) {
      if (key in out) {
        throw new Error(`Duplicate i18n message key across catalog domains: "${key}"`);
      }
      out[key] = value;
    }
  }
  return out;
}
