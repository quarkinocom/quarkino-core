/**
 * Which spec keys an entry actually answers (#869, #885).
 *
 * An `EntrySpec` carries two `String[]` columns — `disabledGroupIds` and
 * `disabledKeyIds` — that turn parts of a shared form off for one entry. Three
 * places consult them: the editor's write, the public sheet and the compare
 * matrix. They agreed by coincidence rather than by construction, and one of
 * them did not consult them at all.
 *
 * ## The bug that produced this file
 *
 * `putEntrySpecForAdmin` validated **every active key** and the disable lists
 * were nowhere in the expression. `validateSpecValues` iterates the KEYS, not
 * the submitted values, so a required key absent from the body is an error even
 * when the entry has explicitly turned it off. The entry is then **permanently
 * unsavable**: there is no order of requests that escapes it, because the
 * disable is stored and still ignored on the next attempt.
 *
 * ## Why a filter object and not a filtered list
 *
 * The three callers hold three different key shapes — a resolved key, a
 * localized one, a compare column — and two of them need the GROUP decision
 * separately, to drop an empty group from the output. A function returning a
 * filtered array would serve one caller and be copied by the other two, which is
 * how they came to disagree in the first place. What is shared is the
 * **predicate**, and it is the whole of what they have in common.
 *
 * 🔴 A disabled GROUP disables its keys. A caller that checked only
 * `disabledKeyIds` would answer "enabled" for every key of a group somebody
 * turned off — which is why `keyEnabled` takes the group id and is not a
 * one-argument function.
 */

export interface SpecDisableLists {
  disabledGroupIds: readonly string[];
  disabledKeyIds: readonly string[];
}

export interface SpecDisableFilter {
  /** False when the operator turned this whole group off for this entry. */
  groupEnabled(groupId: string): boolean;
  /** False when the key OR its group is off. Both, always — see the note above. */
  keyEnabled(groupId: string, keyId: string): boolean;
  /** Every key id the lists switch off, given the form's group → keys shape. */
  disabledKeyIdsWithin(
    groups: readonly { id: string; keys: readonly { id: string }[] }[],
  ): Set<string>;
}

export function specDisableFilter(lists: SpecDisableLists): SpecDisableFilter {
  const groups = new Set(lists.disabledGroupIds);
  const keys = new Set(lists.disabledKeyIds);
  return {
    groupEnabled: (groupId) => !groups.has(groupId),
    keyEnabled: (groupId, keyId) => !groups.has(groupId) && !keys.has(keyId),
    disabledKeyIdsWithin(shape) {
      const out = new Set<string>();
      for (const group of shape) {
        for (const key of group.keys) {
          if (groups.has(group.id) || keys.has(key.id)) out.add(key.id);
        }
      }
      return out;
    },
  };
}
