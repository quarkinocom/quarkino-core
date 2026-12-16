/**
 * The shop content type the catalog reads. Still a literal, as it was in M2 —
 * widening "a product" to "any type with `sale.enabled`" is T29.16's job, and
 * doing it here would change the query layer's SQL as well.
 *
 * Its own module (M71 T71.4) so the reference data that creates the type can
 * name it without importing the read service and everything behind it.
 */
export const PRODUCT_TYPE_KEY = "product";
