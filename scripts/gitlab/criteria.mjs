/**
 * @file scripts/gitlab/criteria.mjs
 * @description A task's acceptance criteria, read the same way from the
 * breakdown document and from the issue generated from it (#880).
 *
 * Pure — no network, no filesystem — because three readers share it: the
 * tracker audit (`ac-drift.mjs`), the mirror that records each issue's list
 * (`build-index.mjs` → `docs/issue-criteria.json`), and the offline test that
 * compares the mirror with the documents in the gate. Two copies of "what counts
 * as a criterion" would drift the way the criteria themselves did.
 */

import { createHash } from "node:crypto";

/** Where a criteria block starts: the document's bold field, or the issue's heading. */
const AC_HEADING = /(?:\*\*Acceptance Criteria[^\n]*|^## Acceptance Criteria[^\n]*)\n/m;
/** Where it ends: the next field or section, whichever writing it uses. */
const BLOCK_END = /\n(?:\*\*Definition of Done|## )/;
const ITEM = /^\d+\.\s+/;

/**
 * The numbered criteria, whitespace-normalised — or null when there is no
 * criteria block at all, which a caller must report rather than read as "none".
 *
 * An item runs from its number to the next number, a blockquote line (the
 * annotation a sync leaves under the list) or the end of the block, so an item
 * that wraps is one item and a note under the list is not part of the last one.
 *
 * @param {string | null | undefined} text
 * @returns {string[] | null}
 */
export function criteriaOf(text) {
  const head = AC_HEADING.exec(text ?? "");
  if (!head) return null;
  let block = text.slice(head.index + head[0].length);
  const end = BLOCK_END.exec(block);
  if (end) block = block.slice(0, end.index);

  const items = [];
  let current = null;
  for (const line of block.split("\n")) {
    if (ITEM.test(line)) {
      if (current !== null) items.push(current);
      current = line.replace(ITEM, "");
    } else if (/^\s*>/.test(line)) {
      if (current !== null) items.push(current);
      current = null;
    } else if (current !== null) {
      current += ` ${line}`;
    }
  }
  if (current !== null) items.push(current);
  const normalised = items.map((item) => item.replace(/\s+/g, " ").trim()).filter(Boolean);
  return normalised.length > 0 ? normalised : null;
}

/**
 * A short, stable fingerprint of a criteria list — what the mirror records, so
 * the gate can compare contents without the repository carrying every issue's
 * text twice. Content, not count: #614 had four against four and different
 * words.
 *
 * @param {string[] | null} items
 * @returns {string | null}
 */
export function criteriaDigest(items) {
  if (!items) return null;
  return createHash("sha256").update(items.join("\n")).digest("hex").slice(0, 16);
}

/**
 * Task id → its section of a breakdown document, split the way the generator
 * reads it (`### T30.22 — …` to the next task heading).
 *
 * @param {string} doc
 * @returns {Map<string, string>}
 */
export function sectionsOf(doc) {
  const sections = new Map();
  const parts = doc.split(/^### (T\d+\.\d+[a-z]?) — /m);
  for (let i = 1; i < parts.length; i += 2) sections.set(parts[i], parts[i + 1]);
  return sections;
}
