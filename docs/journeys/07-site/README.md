# The site around the content

A page alone is not a website. Somebody must find it from a menu, arrive at it from an old address, see
its picture, scan its code from a poster, and reach it from a search engine. This folder is that layer:
the media library and the rules for files, the navigation menus, the redirects and the list of addresses
nobody found, the link check, the short links, and what is told to search engines.

## Who takes part

- **Visitor.** Reads menus, pictures and the sitemap, follows short links and old addresses. Never signs
  in for any of it.
- **Editor.** Uploads, describes, crops, builds menus, mints short links. The built-in editor role holds
  content, forms, media, menus, specs and taxonomy in full.
- **Writer.** Holds the writing level of content or media: may work with files and links, not delete
  files and not change the rules for them.
- **Operator of the instance.** Upload policies, the settings behind redirects and quotas, the storage
  locations and the moves between them.
- **Search engine, feed reader, chat application.** Reads `/seo/*` and `/s/*`.
- **The storefront.** A separate program. It draws the menu, forwards `/s/…` and `/seo/…` to the API, and
  asks the API what to do with an address it does not know.
- **The system.** Writes automatic redirects when a page moves, mints short links for types that ask for
  it, counts hits, rebuilds the sitemap, sweeps unfinished uploads, scans files.

## The map

```mermaid
flowchart LR
  subgraph files["Files"]
    pol["Upload policies"] --> up["Uploading files"]
    up --> lib["Media library"]
    lib --> pic["Pictures and video"]
    lib --> priv["Private files and their links"]
  end
  subgraph store["Where files are kept"]
    loc["Storage locations: test, private, fallback, mirror"] --> move["Moving files between locations"]
  end
  pol -.->|"a rule's target"| loc
  up --> loc
  subgraph nav["Finding the way"]
    menu["Menus"] --> item["Menu items"]
    red["Redirects"]
    nf["Broken addresses"] --> red
    chk["Link checks"]
    sl["Short links"]
  end
  subgraph se["Being found"]
    seo["Canonical, robots, sitemap"]
  end
  entry["Entries (06-editorial)"] -->|"slug or parent changes"| red
  entry -->|"created, when its type asks"| sl
  entry --> seo
  entry -->|"text is read"| chk
  lib -->|"picture of"| entry
  lib -->|"icon of"| item
  visitor["Visitor on a dead address"] --> nf
  red -->|"301 or 302"| visitor
```

## The states of the records

| Record            | States                                                                                     | Who moves it                                                                |
| ----------------- | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| Upload grant      | `PENDING` → `CONFIRMED`; or `REJECTED`; or `SWEPT`                                         | The uploader's confirm; a refusal of the content; the sweep                 |
| Asset             | Scan `SKIPPED`, or `PENDING` → `CLEAN`, `INFECTED`, `FAILED`                               | The scan worker. Only `SKIPPED` and `CLEAN` are ever served                 |
| Upload policy     | System (cannot be deleted) or custom                                                       | Operator with `media.config`                                                |
| Menu, menu item   | Active or not. An inactive parent hides everything below it                                | Editor                                                                      |
| Redirect          | Enabled or not; `MANUAL` or `AUTOMATIC`; `exact` or `pattern`                              | Editor; a page move; an import                                              |
| Not-found address | Waiting, dismissed, waiting again; or evicted                                              | Visitors make it, an editor dismisses or restores it, the ceiling evicts it |
| Link-check run    | `PENDING` → `RUNNING` → `COMPLETED` or `FAILED`                                            | The worker. A worker that dies leaves `RUNNING`                             |
| Short link        | Enabled or not; live, expired; its key retired after deletion                              | Editor; the clock                                                           |
| Storage location  | From the environment, or made in the panel; active, private, fallback or mirror by setting | Operator with the storage permission; a migration that activates its target |
| Storage migration | `QUEUED` → `RUNNING` → `COMPLETED`, `FAILED` or `CANCELLED`; then its source cleared once  | The worker; the operator's cancel and delete-source                         |
| Sitemap shard     | Stored or absent                                                                           | Half a minute after an entry is saved, or the first reader                  |

## Whose is it

Read this before building a screen with an organisation switcher.

| Belongs to the whole instance                                           | Belongs to one organisation                         |
| ----------------------------------------------------------------------- | --------------------------------------------------- |
| Redirects, not-found addresses, menus, upload policies, sitemap, robots | Assets, upload grants, short links, link-check runs |

An editor of any organisation who holds the permission edits the instance's menus and redirects for
everybody. Media is always the acting organisation's own, even for someone whose grant reaches all
organisations. A short link follows the reach of the grant, verb by verb.

## Refusals every screen here meets

| What is different                                                      | The answer                                | What the person sees and does                                               |
| ---------------------------------------------------------------------- | ----------------------------------------- | --------------------------------------------------------------------------- |
| The access token ran out                                               | 401 `auth.access_expired`                 | Nothing: the panel refreshes and repeats. A form must keep its content      |
| Not signed in, or a broken token                                       | 401                                       | Sign-in page                                                                |
| Without the permission                                                 | 403                                       | The entry is not in the navigation; a typed address shows "no access"       |
| Second-factor policy is `required` and this session has not stepped up | 403 `STEP_UP_REQUIRED` on any write       | Give the code, then the same write again ([access](../01-access/README.md)) |
| A field missing, too long, or unknown                                  | 400 `REQUEST_VALIDATION`, names fields    | The field is marked. An empty change names the field `_`                    |
| A rule of the service                                                  | 422 `VALIDATION_FAILED`, `details.fields` | The field is marked with a sentence in the reader's language                |
| Too many calls                                                         | 429                                       | Wait; nothing was written                                                   |
| The connection drops after a write                                     | no answer                                 | None of these writes takes an idempotency key: reload before repeating      |

Error texts come in the negotiated language, so a Persian panel shows Persian refusals. The _fields_ named
in `details.fields` are technical names and never translated.

## Neighbouring folders

- [Editorial work](../06-editorial/README.md): entries, the page tree that writes redirects, the album
  downloads that are private files.
- [Content model](../05-content-model/README.md): which type has short links, SEO, hierarchy; which field
  names which upload policy.
- [Instance](../04-instance/README.md): the settings used here, and the assistant that proposes
  alternative texts.
- [Governance](../03-governance/README.md): bulk deletion of media, the audit log, change history.
- [Catalogue](../09-catalogue/README.md): product pictures.
- `15-data-support`: importing and exporting redirects.

## The files

| File                                                                   | What it tells                                                                               |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| [media-library.md](media-library.md)                                   | Find, sort, describe, see where a file is used, delete, clean up                            |
| [uploading-files.md](uploading-files.md)                               | Through the API, from the text editor, and straight to storage                              |
| [pictures-and-video.md](pictures-and-video.md)                         | Where the crop looks, the video's cover, and what a visitor is served                       |
| [my-private-files.md](my-private-files.md)                             | A person opens a private file they sent, through a short-lived link                         |
| [upload-policies.md](upload-policies.md)                               | The rules a file must meet, trying one, rebuilding the sizes                                |
| [menus.md](menus.md)                                                   | Make a menu, switch it, remove it; what the storefront reads                                |
| [menu-items.md](menu-items.md)                                         | Add, change, nest, order and remove the entries of a menu                                   |
| [redirects.md](redirects.md)                                           | Old address to new: by hand, by pattern, and by itself                                      |
| [broken-addresses.md](broken-addresses.md)                             | What visitors asked for and nobody found                                                    |
| [link-checks.md](link-checks.md)                                       | Which links in our own text are dead                                                        |
| [short-links.md](short-links.md)                                       | Short addresses, printed codes, campaigns, and the visitor who follows                      |
| [seo-and-sitemap.md](seo-and-sitemap.md)                               | Canonical address, robots, site identity, sitemap                                           |
| [private-files.md](private-files.md)                                   | Files nobody reads by address, and the signed links that open one                           |
| [storage-locations.md](storage-locations.md)                           | Where files are stored: locations, tests, the private location, the fallback and the mirror |
| [moving-files-between-locations.md](moving-files-between-locations.md) | Moving every file to another location, activating it, and clearing the source               |
