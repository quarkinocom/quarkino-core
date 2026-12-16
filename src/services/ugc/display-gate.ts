/**
 * The one place a public UGC surface asks whether it may be shown (#899).
 *
 * `config.ugc.displayActive: false` is the operator saying **do not show this
 * surface**, and before this module the three public readers answered it three
 * ways: comments withheld everything, the content page omitted its section, and
 * reviews withheld the list while continuing to publish the **rating summary**.
 * Turning reviews off withdrew the opinions and kept the stars.
 *
 * ## Why this takes the read as a callback instead of returning a boolean
 *
 * The defect was not a missing check. `getPublicReviews` **had** the check — it
 * ran it one statement too late, after the aggregate it was supposed to
 * withhold had already been computed. A `displayIsActive(config)` helper would
 * have been called in exactly the same wrong place and changed nothing: it
 * standardises the question while leaving the ORDER, which is where the answer
 * actually leaked.
 *
 * Taking the read as a callback makes the order structural. Everything the
 * surface would serve is inside a function that is not called, so a reader
 * cannot compute an aggregate before the switch is consulted — not because an
 * author remembered, but because there is nowhere to put it.
 *
 * The withdrawn value is the caller's, because the three surfaces genuinely
 * answer in different shapes — an empty page, an empty page with an empty
 * summary, and an omitted section. What they may not differ on is WHETHER, and
 * that is the part this owns.
 */
export async function ifDisplayed<T>(
  config: { readonly displayActive: boolean },
  withdrawn: T,
  read: () => Promise<T>,
): Promise<T> {
  return config.displayActive ? read() : withdrawn;
}
