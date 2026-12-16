# An article or a product, from its model to being found

A thing to read or to buy needs a shape, words, a second pair of eyes, another language, a moment to appear,
and paths that lead to it. Five people, if the house is large; the same person five times, if not.

## Who, and what must be true first

- **Developer or model owner**: content types, fields, taxonomies. **Writer**, **reviewer**, **translator**,
  **publisher**: each by their content grant on the type ([roles](../03-governance/roles.md)).
- **Visitor, search engine, storefront**: later, at the same address.
- Languages are configured; the worker runs (schedules, translations, page refreshes).

## The walk in one picture

```mermaid
sequenceDiagram
  participant M as Model owner
  participant E as Writer
  participant A as API
  participant R as Reviewer
  participant W as Worker
  participant S as Storefront
  participant V as Visitor
  M->>A: "POST /admin/content-types/, fields, terms"
  E->>A: "POST /admin/entries/ (draft)"
  E->>A: "PATCH /admin/entries/{id}"
  E->>A: "POST /admin/entries/{id}/preview-token"
  E-->>R: the link, 15 minutes
  R->>S: opens the draft
  E->>A: "POST /admin/entries/{id}/translate"
  A->>W: translation job
  W->>A: draft of the sister, machine marks
  R->>A: "POST /admin/i18n/review/{id}/approve"
  E->>A: "POST /admin/entries/{id}/publish"
  A->>A: "version, change, page cache dropped"
  A->>W: "ENTRY_PUBLISHED, refresh, sitemap"
  W->>S: signed refresh, if configured
  V->>A: "GET /content/{typeKey}/{slug}/page"
  V->>A: "GET /search/"
```

## The walk

### The model

1. [The type](../05-content-model/content-types.md), its [fields](../05-content-model/content-fields.md) and
   [field sets](../05-content-model/field-sets.md), [taxonomies](../05-content-model/taxonomies.md) and
   [terms](../05-content-model/terms.md). For a product also [sale rules](../05-content-model/sale-rules.md),
   options, [specifications](../05-content-model/spec-forms.md). The panel draws the form from
   [field metadata](../05-content-model/field-metadata.md): nobody writes a form.
2. A change of the model is live at once, for drafts and for what is published.

### The words

3. `POST /admin/entries/` with the type, language, title → a draft
   ([finding and writing](../06-editorial/finding-and-writing-entries.md)). `PATCH /admin/entries/{id}` saves;
   each save is a version (the newest 50 are kept). There is no version check: **the last save wins in silence** (**Found** 7 there).
4. Pictures: [upload](../07-site/uploading-files.md), [library](../07-site/media-library.md);
   [blocks](../06-editorial/blocks.md) and [rows](../06-editorial/rows-and-layout.md); terms; the place in the
   [page tree](../06-editorial/page-tree.md). **Terms, blocks and prices do not wait for publication**: on a
   published entry they are live as soon as they are sent.
5. For a product: [units](../09-catalogue/variants-and-units.md), [stock](../09-catalogue/stock-movements.md),
   [prices](../06-editorial/entry-prices.md).

### The eyes

6. `POST /admin/entries/{id}/preview-token`: a link for 15 minutes
   ([publishing](../06-editorial/publishing-and-scheduling.md) J1). The reviewer needs no account. They answer
   by a [remark](../03-governance/remarks.md) that mentions the writer, or a label; there is no "approve" for
   an original, only for a machine's translation.

### The other language

7. By hand: `POST /admin/entries/{id}/translations`, or by machine: `POST /admin/entries/{id}/translate`, and
   the job's state by `GET /admin/entries/{id}/translate/{jobId}` ([translations](../06-editorial/translations.md)).
8. The reviewer's queue `GET /admin/i18n/review/` ([translation review](../04-instance/translation-review.md)):
   source beside target, correct, approve. While marks stand, publishing answers 403 `entry.needs_review`,
   if the setting asks for review.
9. Rejecting tells nobody. The person who asked finds the draft as it was.

### The moment

10. `POST /admin/entries/{id}/publish`, or a time: `PATCH /admin/entries/{id}/schedule` (J2, J3). The sweep runs
    each minute, at most 100 at a time; `content.schedule_failed` when one is refused.
11. At once: a version, a change record, the fact `ENTRY_PUBLISHED`
    ([webhooks](../14-messaging/webhooks.md) see `content.entry.published`), the composed pages of it and of
    what quotes it dropped from our cache, a refresh to the storefront when one is configured
    [src/services/content/content-page.service.ts:365-394]. **No audit row** for a publish by a person.
12. A changed address leaves a [redirect](../07-site/redirects.md) by itself; a
    [short link](../07-site/short-links.md) is made if the type says so.

### Being found

| Path                | When                                            | What can keep it out                                                                                 | Told in                                                 |
| ------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| Its own address     | At once; a kept page up to 60 s                 | Role or entitlement on it; another shop's key                                                        | [reading the site](../06-editorial/reading-the-site.md) |
| Lists and filters   | At once, answers kept 60 s                      | Wrong terms; a pin that has ended                                                                    | the same                                                |
| Search              | With the save, by the database                  | A word that is in a field which is not searched                                                      | [searching](../08-engagement/searching-and-saving.md)   |
| Menus               | **Never by itself**                             | An item is a typed path: nobody told the menu, and a moved page breaks it until the redirect answers | [menu items](../07-site/menu-items.md)                  |
| Sitemap             | About 30 s after the save, then an hour outside | "No index", a gate, `robots_disallow`                                                                | [SEO](../07-site/seo-and-sitemap.md)                    |
| Related             | Once a day                                      | Nothing in common                                                                                    | [reading the site](../06-editorial/reading-the-site.md) |
| Shop grid           | At once; facets with the save                   | No unit, no price, sale window                                                                       | [browsing](../09-catalogue/browsing-the-shop.md)        |
| Collections         | By hand, or by the rule                         | —                                                                                                    | [collections](../08-engagement/collections.md)          |
| Campaign, broadcast | By somebody                                     | —                                                                                                    | [campaign](campaign.md)                                 |

## Decision points

- **Publish one language or all?** Each language is its own entry with its own publish. A missing default
  language sends `content.published.missing_default_locale` to staff.
- **Take it offline or delete?** Offline is a draft again, and its address 404 from now. Trash can be
  [restored](../06-editorial/versions-trash-and-restore.md); links that pointed at it show in
  [broken addresses](../07-site/broken-addresses.md).
- **Change a published thing**: a save **is** the publication. There is no draft beside a published entry
  (a machine's or a colleague's eyes come after).

## Where it breaks off, and how it is picked up

| Where                          | What is left                            | How to go on                                                                                   |
| ------------------------------ | --------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Browser died while writing     | The last save                           | There is no server draft of an unsaved form                                                    |
| Preview link expired           | 401 `content.preview_token_invalid`     | Make another                                                                                   |
| Translation job failed         | `automation.translation_failed`         | Ask again; a dead provider sends `automation.provider_down`                                    |
| Scheduled, refused at its hour | Draft, tried again each minute          | Mend it; read the mail                                                                         |
| Worker stopped                 | Published by hand works; schedules wait | They all go out together when it returns, 100 a sweep                                          |
| Storefront did not refresh     | Old page                                | It expires by itself; check the refresh queue and its secret                                   |
| Terms set, then data saved     | The terms are undone                    | Set them again after the last save ([writing](../06-editorial/finding-and-writing-entries.md)) |

## What others see at the same moment

- **A colleague in the same entry**: nothing, and their save overwrites the first one's. **A visitor reading**: the old page
  until they load again. **Another language's editor**: `automation.sisters_stale` when the source changed.
- **A buyer with it in the basket**: the new price at the next read, with a word about the move.

## Hand-overs

Model owner → writer (a form appears); writer → reviewer (a link in a chat, outside); requester →
machine → reviewer (a queue, no message); publisher → storefront (cache); editor → whoever keeps the menu
(**nothing**).

## Seen as a product

1. **A published entry cannot be reworked in quiet.** Preview works for drafts; the live one is edited live.
2. Two editors of one entry lose one of their works, unseen; the [versions](../06-editorial/versions-trash-and-restore.md)
   are the only way back.
3. A menu holds typed text. The one object that knows where a page is is not asked.
4. Publishing is not an audit row though scheduling is ([publishing](../06-editorial/publishing-and-scheduling.md));
   the version and the change record are the only trace.
5. A change of price does not refresh composed pages (it does not call the refresh;
   [entry prices](../06-editorial/entry-prices.md)): the page may show the old price for up to an hour, longer behind a storefront's own cache.
