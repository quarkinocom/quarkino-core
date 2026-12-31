# Public profile

A person who writes reviews or comments may have a face: a handle, a name, a few lines, a picture, and
the list of what of theirs was approved. It is opt-in, and a moderator sees it before the public does.

## Who, and what must be true first

- The `public_profiles` feature; without it all three operations are 404.
- The owner: signed in, not in a support visit. The public: anybody. The moderator decides in
  `08-engagement` ([`PATCH /admin/ugc/profiles/{userId}/moderate`](../../endpoints/scenarios/admin-ugc/PATCH_admin_ugc_profiles_userId_moderate.md)).
- A picture is an image of the media library that the person may use (`06-editorial`).

## The map

```mermaid
stateDiagram-v2
  [*] --> Pending: PUT, handle claimed
  Pending --> Approved: moderator
  Pending --> Rejected: moderator
  Approved --> Pending: PUT, any edit
  Rejected --> Pending: PUT
  Approved --> Visible: isPublic true
  Visible --> Hidden: PUT isPublic false, and pending again
  Hidden --> Pending: needs a moderator again
```

## Journeys

### J1. A person makes themselves a public face

**Where they are.** "My account", "Public profile".

1. → `GET /me/profile/public` → `{ profile: null }` the first time.
2. They choose a handle and the rest → `PUT /me/profile/public`
   `{ handle, displayName, bio, avatarAssetId, isPublic }` → 200, the profile itself (not wrapped, unlike
   the read), `profileStatus: PENDING`. The handle is stored lower-cased.
3. The page says "Being looked at". A moderator approves it.
4. It is at `GET /profiles/{handle}`.

**Result.** A public page with the approved posts of the person.

**If, and else.**

| What is different                                           | The answer                                                                     | What the person sees               | What next                                          |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------ | ---------------------------------- | -------------------------------------------------- |
| No handle, under 3, over 30                                 | 400 naming `handle`                                                            | By the field                       | —                                                  |
| A space, a dash at an edge                                  | 400 `ugc.handle_must_be_3_30_lowercase`                                        | —                                  | Show the rule beforehand                           |
| Persian letters                                             | The same: latin letters, digits, `_` and `-` only                              | —                                  | The name may be in any script                      |
| Reserved (`admin`, `support`, …)                            | 409 `ugc.that_handle_is_reserved`                                              | —                                  | —                                                  |
| Taken                                                       | 409 `ugc.that_handle_is_already_taken`; what they had stays                    | —                                  | There is no "is it free" call: each try is a write |
| A picture that is private and not theirs, no image, or gone | 422 `ugc.avatar_must_be_your_own_or_a_public_image`, one answer for all        | By the picture                     | —                                                  |
| Their own private image                                     | 200; whether a visitor can load it is the media folder's matter (_unverified_) | Perhaps a broken picture           | —                                                  |
| `profileStatus` in the body                                 | 400                                                                            | —                                  | —                                                  |
| A key left out                                              | Name, lines and picture become **empty**; only `isPublic` keeps its value      | A lost biography                   | Always send the whole                              |
| An approved one, one letter changed                         | 200, PENDING: the page is 404 until approved again                             | "Your profile is not visible now"  | Say it before saving                               |
| Only to hide it                                             | The same: hidden and pending                                                   | Showing it again needs a moderator | —                                                  |
| Rejected                                                    | The status; the moderator's note is not shown                                  | "Rejected", and no reason          | Guess and try again: a **dead end** of a kind      |
| A second click                                              | 200 again, pending again                                                       | —                                  | —                                                  |

**What else changes.** The profile waits in the moderators' list. Nobody is notified, neither they nor
the person when it was decided (in this code; messages of the moderation are in `08-engagement`).
Changing the handle frees the old one at once, and somebody may take it and stand where the links point.

**Order and time.** An edit between the moderator's look and their press: they approve what they did not
see (there is no version).

**Can it be taken back.** It can be hidden. It cannot be deleted by the person, and the handle stays
theirs; an erasure deals with it by the personal-data map.

### J2. A visitor looks at an author

**Where they are.** A review or a comment on the site, signed in or not.

1. From a review, the name → `GET /profiles/{handle}` → handle, name, lines, picture (`avatarUrl`: its `card` size, never the file as it was sent, which may say where it was taken), posts (kind, rating,
   title, body as HTML, the page it is on, the date), total, page.
2. They page through the posts, at most a hundred at a time.

**Result.** What was approved, and nothing about the person beside it: no id, no email.

**If, and else.**

| What is different                  | The answer                                          | What the visitor sees | What next                          |
| ---------------------------------- | --------------------------------------------------- | --------------------- | ---------------------------------- |
| Unknown, hidden, pending, rejected | 404 `ugc.profile_not_found`, byte for byte the same | "No such profile"     | —                                  |
| `CaseCheck`                        | 200, lower-cased                                    | —                     | One canonical address for the page |
| No posts; a page past the end      | 200, an empty list                                  | "Nothing yet"         | —                                  |
| `pageSize=1000`                    | 400                                                 | —                     | —                                  |
| The author was closed or erased    | 404 `ugc.profile_not_found`, the same answer        | "No such profile"     | Back when the account is reopened  |
| Another language                   | Posts as written                                    | `dir="auto"` per post | —                                  |

**What else changes.** Nothing.

**Order and time.** A post taken down is gone at the next read.

**Can it be taken back.** Nothing to take back.

## Seen as a product

1. **Fixed (F-067, #251):** `findPublicProfileByHandle` (`src/repositories/ugc/public-profile.repository.ts`) requires the account to be `ACTIVE` and not deleted, and so do the posts the profile lists. An entry's threads, reviews and their counts, the rating average and breakdown, and the composed page's aggregate read through one filter (`APPROVED_PUBLIC` in `src/repositories/ugc/ugc-post.repository.ts`) that leaves out a post whose account is not active or is deleted; a guest's post stays. Deactivating, reactivating or erasing the account refreshes the cached pages of the entries it posted on: engagement reads them before the change and busts them after the commit (`kernel.account.standingChange`).
2. Every edit takes the page down, also a hide or a typo. Keep the approved version public until the new
   one is decided. Checked.
3. A rejection has no reason for the person, though the moderator writes one. Checked: the note is in no
   answer of theirs.
4. `PUT` replaces name, lines and picture, and keeps `isPublic`: half a replace. `GET` wraps, `PUT` does
   not. Checked.
5. No check of a handle, no history of handles, no redirect, no cooling-off before reuse.
6. No entry title links anywhere: a visitor reads the name of the page a review is on and has no address.
7. No way to delete the profile.

## Operations told here

| Operation                | Journey | Scenario document                                                      |
| ------------------------ | ------- | ---------------------------------------------------------------------- |
| `GET /me/profile/public` | J1      | [scenario](../../endpoints/scenarios/profile/GET_me_profile_public.md) |
| `PUT /me/profile/public` | J1      | [scenario](../../endpoints/scenarios/profile/PUT_me_profile_public.md) |
| `GET /profiles/{handle}` | J2      | [scenario](../../endpoints/scenarios/profile/GET_profiles_handle.md)   |
