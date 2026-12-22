/**
 * Dropping a composed page from the cache, as a module that hangs its own rows on entries asks
 * it (F-375, F-379). Part of content's public entry: a review, a price or a comment changes what
 * an entry's page shows, and the page is rebuilt only when it is dropped.
 */
export { bustContentPagesForEntry } from "../../../services/content/content-page.service.js";
