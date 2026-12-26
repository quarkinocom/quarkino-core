# D-015 — A guest's review is not held to one per entry

- **Status:** proposed on 2026-12-26, with the behaviour already in the code
- **Author:** Quarkino Core maintainers
- **Date:** 2026-12-26
- **Issue:** quarkinocom/quarkino-core#262 (F-376)

## The question

One account may leave one live review on one entry; the database holds that
(`ugc_posts_one_review_per_user`). On a type with `allowGuests`, a guest may leave any number, and each
one that is published counts in the entry's average. What could the rule be held by, for a person with
no account?

## The decision

Guests are exempt from the rule. A shop whose average must count people switches guest reviews off for
the type (`requireLogin: true`, or `allowGuests: false`), and the rule of the account then holds.

## Why nothing a guest gives can carry the rule

| Held by                                   | Why not                                                                                                                                                                                                                                                                                                       |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The email or the phone they typed         | Nobody checks it, so it is as free to change as the text: `a@example.com`, then `b@example.com`. The type may not ask for one at all. And it harms others: whoever types another person's address uses up that person's review, and the 409 tells anybody who asks that this address has reviewed this entry. |
| A verified email (a link or a code first) | The only one that holds. It is a new flow (a review waiting for a click, an expiry, a message to an address a stranger typed, which is a way to send mail to anybody) and it asks for exactly what signing in by a code already gives. `requireLogin` with sign-in by code is that flow.                      |
| The network address                       | One address is a household, an office or a whole mobile carrier behind one gateway, so it refuses honest people; a phone switched off and on has another.                                                                                                                                                     |
| A cookie or a fingerprint of the browser  | A private window has neither. A fingerprint is new personal data, kept to follow people who are not signed in.                                                                                                                                                                                                |

## What the systems shops know do

- **WordPress and WooCommerce** (a product review is a comment): a second comment is refused only when
  the post, the parent, the author's name, the email **and the text** are the same, and a flood is
  slowed down. Another text from the same email is accepted
  ([`wp_allow_comment`](https://developer.wordpress.org/reference/functions/wp_allow_comment/)). The
  lever offered to a shop is another: reviews only from
  [verified owners](https://woocommerce.com/document/product-reviews/).
- **Adobe Commerce**: whether guests may write reviews is a
  [setting](https://experienceleague.adobe.com/en/docs/commerce-admin/marketing/merchandising/product-reviews/product-reviews),
  and a review is shown only once a moderator approves it.

## What holds a guest here instead

- A type starts with `moderation: "manual"`: a guest's review waits, and a waiting review is in neither
  the list nor the average. A moderator sees its address, contact and text beside the others.
- Ten posts in ten minutes from one address (429).
- The same text again on the same entry from the same address inside 24 hours goes to spam.
- A rating with no text is refused from a guest (422).

## The cost

On a type with `allowGuests: true` **and** `moderation: "auto"`, one person can move an average, slowly.
That pair is the shop's own choice, and the panel should say so where it is made.

## What would change this

Guest reviews with a proved address (the link in an order's message, for example). The rule would then
be held by that proof, with a partial unique index like the account's.
