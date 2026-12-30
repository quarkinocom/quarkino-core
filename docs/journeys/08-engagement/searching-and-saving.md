# Searching and keeping

Three things with one purpose, to find something again. The site's search box looks through published
entries and taxonomy terms. A saved search keeps a **filtered listing of one content type**, not what
was typed in the search box. A saved article keeps one entry. The shop's product search is in
[browsing the shop](../09-catalogue/browsing-the-shop.md); the panel's own search is in
[panel shell](../04-instance/panel-shell.md).

## Who, and what must be true first

- **Anybody** searches, with the switch `search` on. The answer is the same for everybody: a session is
  not looked at.
- **What can be found:** entries that are published, not deleted, of a type marked searchable, not
  `noindex`, in the language asked for, open to everybody; and active terms of active taxonomies. An
  entry is matched and quoted only by its title, its meta description and the fields the public may
  read: a field behind a read permission, or computed from one, is in neither the index nor the snippet.
- **A signed-in person** keeps searches (no switch, at most 25) and articles (no switch: the routes
  belong to the engagement module itself [src/modules/engagement/module.ts:33]).
- **Term links** follow their vocabulary's `pathPattern` where it has one, else the setting
  `term_path_pattern` (default `/{key}/{slug}`). Changing either leaves one redirect rule per
  vocabulary, so a term link someone saved from before still leads to its page (#304).
- **The engine** is the built-in full text unless the setting `search_provider` names another that is
  composed here; an unknown name falls back to the built-in one and logs it.

## The map

```mermaid
flowchart TD
  Q["Search box"] --> R["Results: entries and terms, best first"]
  R --> E["An entry's page"]
  E -->|"bookmark"| A["Saved articles"]
  A --> E
  L["A type's filtered listing (06-editorial)"] -->|"keep this filter"| S["Saved searches"]
  S -->|"run"| N["Today's answer to the same filter"]
  N --> E
  S -->|"filter no longer exists"| X["Refused, by name"]
  X --> D["Delete it"]
```

## Journeys

### J1. Look for something in the search box

**Where they are.** Anywhere on the site, typing.

1. While typing → `GET /search/?q=blue%20sap&locale=fa&pageSize=5` → `{query, page, pageSize, total,
results}`; each result has `kind` (entry or term), `type`, `slug`, `title`, `url`, `snippet` with the
   match marked, `score`.
2. Press enter → the same with `page=1&pageSize=20`.
3. Narrow to articles → `types=article,guide`. Terms stay in the answer whatever `types` says.
4. Press one → its `url`.

**Result.** All words must match; the last one may be a beginning; quotation marks keep words together.
A title counts more than a body.

**If, and else.**

| What is different                            | Answer                        | What the person sees                                                        | What they can do next     |
| -------------------------------------------- | ----------------------------- | --------------------------------------------------------------------------- | ------------------------- |
| Nothing typed                                | 400 `REQUEST_VALIDATION`, `q` | The client should not ask                                                   | Type                      |
| Only spaces or signs                         | 400 `search.query_required`   | The same                                                                    | Type                      |
| Nothing found                                | 200, empty                    | No results; no suggestion, no correction                                    | Other words               |
| `locale` left out                            | 200                           | Entries of the instance's default language; not negotiated from the browser | Send `locale` for another |
| A language with no results                   | 200, terms only               | Terms are searched in every language                                        | —                         |
| A piece for members, as a member             | 200                           | Not found, though they may read it                                          | Browse to it              |
| A piece still in early access, or for a role | 200                           | Neither found nor counted, for everybody (#336)                             | Wait for its date         |
| A word only in a restricted field            | 200                           | Not found; the snippet never quotes that field                              | —                         |
| An unknown content type in `types`           | 200                           | Terms only, no error                                                        | —                         |
| `pageSize` above 50                          | 400 `REQUEST_VALIDATION`      | A fault of the client                                                       | —                         |
| The same question again with the ETag        | 304                           | Nothing                                                                     | —                         |
| The switch is off                            | 404                           | The client hides the box                                                    | —                         |

**What else changes.** Nothing: no log of what people look for, no "searched and not found".

**Order and time.** Entries are found as soon as they are saved published; answers may be a minute old.
Setting or lifting a field's read permission or computation rebuilds the type's index in the same
transaction.
Equal scores are ordered by kind and id.

**Can it be taken back.** —

### J2. Keep a filter, and ask it again in September

**Where they are.** Signed in, on a filtered listing of one type.

1. Save → `POST /me/saved-searches/` with `{name, typeKey, filters: {fields: <the same tree the listing
takes>}}` → 200 with the saved one.
2. Months later → `GET /me/saved-searches/` → `{data, limit: 25}`, newest first.
3. Press it → `GET /me/saved-searches/{id}/run?page=1&pageSize=20` → the same answer as the type's public
   listing gives **today** to this person, on this site and in this language: the run reads the
   storefront key (`x-storefront-key`, the one `/me` read that does) and the negotiated language, and
   lists that organisation's entries, in that language, with that site's links.
4. Not needed → `DELETE /me/saved-searches/{id}` → 204.

**Result.** The question was kept, not the answer: something unpublished since is gone, something new is
there, and a right lost since is lost here.

**If, and else.**

| What is different                                                 | Answer                                     | What the person sees                        | What they can do next              |
| ----------------------------------------------------------------- | ------------------------------------------ | ------------------------------------------- | ---------------------------------- |
| The same name                                                     | 200, same id                               | The old one is replaced without asking      | —                                  |
| A name of spaces                                                  | 400 `saved_search.name_invalid`            | A name is needed                            | Type                               |
| A 26th                                                            | 409 `saved_search.limit_reached` `{limit}` | Full; replacing one of them still works     | Delete one                         |
| An unknown type                                                   | 404 `content.not_found`                    | A fault of the client                       | —                                  |
| A filter unknown here, or of the shop's listing                   | 400 naming it                              | Cannot be kept                              | Leave it out                       |
| Text, terms or sort of the listing                                | 400 naming it                              | Only field values can be kept               | —                                  |
| At running: the field no longer exists, or is not public any more | 400 naming it                              | Refused, never widened                      | Delete it and make another         |
| At running: the type is gone                                      | 404 `content.not_found`                    | Nothing to search                           | Delete it (**dead end** otherwise) |
| A filter added to the run                                         | 400 `REQUEST_VALIDATION`                   | The question cannot be changed while asking | Use the listing                    |
| Somebody else's id                                                | 404 `saved_search.not_found`               | The same as an id that never was            | —                                  |
| Deleted twice                                                     | 404                                        | Done                                        | —                                  |

**What else changes.** Nothing is audited. The whole question is in the
[data copy](../02-people/privacy-and-retention.md).

**Order and time.** The count is read before the write, so two tabs at 24 can end at 26; the list shows 25. Nobody is told when a new answer appears: it is a bookmark and not an alert.

**Can it be taken back.** A deletion, no.

### J3. Keep an article for later

**Where they are.** Reading, signed in.

1. Press the bookmark → `POST /me/saved-articles` with `{entryId}` → 204. Pressing again changes
   nothing, not even the order.
2. Later → `GET /me/saved-articles?page=1&pageSize=20` → `{articles: [{entryId, title, slug, typeKey,
path, image, savedAt}], total, page, pageSize}`, newest first: only entries the person may still read, and
   `total` counts the same rows. `?type=product` keeps one content type (`type` is a content type's key: `product`, or any the shop defined), and `total` counts it alone; a
   key no type has answers an empty list. The dashboard shows the number
   ([my home](../02-people/my-home.md)).
3. Take it out → `DELETE /me/saved-articles/{entryId}` → 204, whether it was there or not.

**Result.** A list to draw as cards: title, picture and the page's address (`type` is `typeKey`'s older name).

**If, and else.**

| What is different                     | Answer                                     | What the person sees                                                         | What they can do next            |
| ------------------------------------- | ------------------------------------------ | ---------------------------------------------------------------------------- | -------------------------------- |
| Not published, deleted, or unknown    | 400 `case.only_a_published_article_can_be` | Cannot be kept                                                               | —                                |
| For members or a role they lack       | 400 `case.only_a_published_article_can_be` | Cannot be kept, as an unpublished one                                        | —                                |
| A product, a page, anything published | 204                                        | It is kept as an "article" as well                                           | —                                |
| Deleted afterwards                    | 200                                        | Left out of the page and of `total`                                          | Nothing: it has no row to remove |
| Unpublished or restricted afterwards  | 200                                        | Left out of the page and of `total`; it comes back when it is readable again | Nothing                          |
| Kept in one language, read in another | 200                                        | A separate piece; the bookmark looks empty there                             | Keep it again                    |
| `pageSize` up to 100                  | 200                                        | As many as asked                                                             | —                                |
| The switch `cases` or `forms` is off  | 200                                        | Bookmarks work: they depend on no switch                                     | —                                |
| Not signed in                         | 401                                        | Sign in                                                                      | Press again                      |

**What else changes.** Nothing is audited. In the data copy as ids and times.

**Order and time.** At once.

**Can it be taken back.** Yes; keeping again puts it first.

## Seen as a product

1. **Fixed (F-058):** the excerpt is marked with private sentinels in the database and `safeSnippet`
   escapes the author's text before turning them into `<mark>`, the only markup in the answer
   (src/services/search/search.service.ts).
   **Fixed (F-654):** the index and the snippet are drawn from `content_public_search_data`, the fields
   the public may read, so a restricted field is neither matched nor quoted; the panel's entry search
   uses the same index and so matches no restricted field for anybody, a recorded loss of recall
   (src/repositories/content/search.repository.ts, docs/upgrade-notes/search-index-public-fields.md).
2. **Fixed (F-257):** with no `locale` the search uses the instance's default language, no longer `en`: an
   instance in Persian only finds entries without the client sending `locale`. It does not negotiate from
   the browser, as before. [src/services/search/search.service.ts]
3. **Fixed (F-055):** the saved list and its count use one predicate, `readableSavedSql` in src/repositories/case/saved-article.repository.ts (published, not restricted, not a template, entitlement), and `saveArticleForUser` applies the reader's gate when saving.
4. **Fixed (F-444, #265):** `countSavedArticles` uses the same `readableSavedSql` predicate as the list, so deleted, unpublished, restricted and gated articles are left out of `total` and the dashboard number. The date rules (early access, a lapsed membership's grace) are in the predicate too (#265), so a page is full while there are rows for it.
5. **Fixed (F-445):** `runSavedSearchById` passes the storefront's address and organisation
   (`getStorefrontUrl`, `storefrontReadScope`), so the run lists that organisation's entries with that
   site's links (src/controllers/content/saved-search.controller.ts).
6. **Fixed (F-446):** it passes the negotiated language as `locale` and `onlyLocale`, so the run answers in
   that language alone (src/controllers/content/saved-search.controller.ts).
7. **Fixed (F-625):** a term's path is built from the instance setting `term_path_pattern` (default
   `/{key}/{slug}`), the one the sitemap and the API use too (src/services/seo/term-path.ts,
   src/repositories/content/search.repository.ts).
8. **Fixed (F-447):** the saved-article routes are mounted with no feature, so bookmarks work without
   `cases` or `forms` (src/modules/engagement/module.ts).
9. A member cannot find what they paid for: search runs as a guest for everybody. Deliberate, and worth a
   decision. [src/controllers/search/search.controller.ts:23]
10. The name "saved search" promises to keep what was typed in the search box, and cannot.
11. The scenario documents of saved searches still say "blocked by #933" where the code was repaired, and
    the one of the saved articles says the list has no pages.
12. Nothing tells the operator what people look for and do not find.
13. No "has this been kept": the page of an entry cannot draw the bookmark filled without reading the list.

## Operations told here

| Operation                             | Journey | Scenario document                                                               |
| ------------------------------------- | ------- | ------------------------------------------------------------------------------- |
| `GET /search/`                        | J1      | [scenario](../../endpoints/scenarios/search/GET_search.md)                      |
| `GET /me/saved-searches/`             | J2      | [scenario](../../endpoints/scenarios/profile/GET_me_saved_searches.md)          |
| `POST /me/saved-searches/`            | J2      | [scenario](../../endpoints/scenarios/profile/POST_me_saved_searches.md)         |
| `GET /me/saved-searches/{id}/run`     | J2      | [scenario](../../endpoints/scenarios/profile/GET_me_saved_searches_id_run.md)   |
| `DELETE /me/saved-searches/{id}`      | J2      | [scenario](../../endpoints/scenarios/profile/DELETE_me_saved_searches_id.md)    |
| `GET /me/saved-articles`              | J3      | [scenario](../../endpoints/scenarios/cases/GET_me_saved_articles.md)            |
| `POST /me/saved-articles`             | J3      | [scenario](../../endpoints/scenarios/cases/POST_me_saved_articles.md)           |
| `DELETE /me/saved-articles/{entryId}` | J3      | [scenario](../../endpoints/scenarios/cases/DELETE_me_saved_articles_entryId.md) |
