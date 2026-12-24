# Content modelling

Before anyone can write a page or list a product, somebody has to decide what a page or a product
**is**: which fields it has, which of them are required, who may see them, how entries are classified,
what specification sheet a product carries, how a page may be laid out and how a type is sold. This
folder tells that work. Nothing here is content; everything here decides what content may be, for the
whole instance at once. A mistake here is therefore wide: one save can change every page of a type, in
every organisation, and the person who made it usually sees none of those pages.

## Who takes part

| Who                    | What they do here                                                         | What lets them                                                                                                                                                                   |
| ---------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The model owner        | defines fields, field sets and content types                              | `content_types.*` (all of it through `content:manage`), **and** speaking for the instance: acting in the root organisation, or holding the permission with the `:all_orgs` scope |
| An author              | reads types and field descriptions to fill a form                         | `content_types.view`; `content:read` reads, `content:author` also creates and edits but may not destroy [src/services/authz/legacy-aliases.ts]                                   |
| The vocabulary keeper  | builds taxonomies and terms                                               | `taxonomy.*` (`taxonomy:manage`)                                                                                                                                                 |
| The product specialist | builds specification sheets                                               | `specs.*` (`specs:manage`)                                                                                                                                                       |
| The layout designer    | makes page templates                                                      | `layout_templates.*` (also inside `content:manage`)                                                                                                                              |
| A shop manager         | sets how a type is sold                                                   | no route permission: each panel asks for its own capability                                                                                                                      |
| A visitor              | browses a vocabulary and a category page                                  | nobody has to sign in                                                                                                                                                            |
| A front end            | asks what the fields of a form, type, profile, setting group or sheet are | the `view` permission of that resource                                                                                                                                           |
| The system             | caches trees, sheets and pages; seeds layout presets                      | —                                                                                                                                                                                |

## The map

```mermaid
flowchart TD
  set["Field sets<br/>a named list of members"] -->|"copied into"| field["Content fields<br/>one definition, many types"]
  field -->|"attached to"| type["Content types<br/>collection, singleton, block"]
  type -->|"config.specFormKey"| sheet["Spec forms<br/>groups and keys"]
  set -->|"copied into a GROUP key"| sheet
  tax["Taxonomies"] --> term["Terms<br/>a tree, six levels"]
  term -->|"specFormId"| sheet
  field -->|"TAXONOMY field names"| tax
  type -->|"config.sale"| sale["Sale rules"]
  type -->|"config.layout.enabled"| layout["Layout templates"]
  type --> meta["Field metadata<br/>what a form renderer reads"]
  sheet --> meta
  type --> entry["Entries<br/>folder 06-editorial"]
  term --> entry
  sheet --> entry
  layout -->|"copied once"| entry
  sale --> shop["Cart, checkout, orders<br/>folders 09 to 13"]
  tax --> public["Public tree and category page"]
```

Two arrows matter more than the rest. **Copied** means the target does not follow the source by
itself: a field set is copied into a field and the set's own edit re-copies it, a layout template is
copied into a page and nothing ever re-copies it. **Named** (a key in a config) means nothing in the
database holds the two together; the services do it instead: a taxonomy is not deleted while a field
names its key (409 `taxonomy.in_use`), and deleting a spec form clears the `specFormKey` of the types
that named it.

## The states of the records

| Record                | States                                 | How it moves                                                       | What is lost for good                                                      |
| --------------------- | -------------------------------------- | ------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| Content field         | active, inactive, deleted              | deactivate and PATCH `isActive`; delete only when attached nowhere | the definition; stored values stay in entries under a key nothing declares |
| Field on a type       | attached, detached                     | attach, reorder, detach; there is no edit                          | the assignment's settings (label, condition, permissions, computation)     |
| Content type          | active, inactive                       | PATCH `isActive`; **no delete route**                              | —                                                                          |
| Field set             | active, retired, deleted               | PATCH `isActive`; delete only when unused and not bound by code    | the set; fields keep their copy                                            |
| Taxonomy              | active, inactive, deleted              | PATCH, DELETE; DELETE refused while fields or entries use it       | on delete: all terms                                                       |
| Term                  | active, inactive, deleted              | PATCH, DELETE                                                      | on delete: its whole subtree and their classifications                     |
| Spec form, group, key | active, inactive, deleted              | PATCH, DELETE                                                      | on delete: every entry's answers below it                                  |
| Layout template       | live, soft deleted                     | DELETE; no restore route                                           | its key, which stays taken                                                 |
| Sale rule             | from the type, from a setting, default | PUT; a key sent as `null` goes back to inherited                   | the earlier value, except in the audit row                                 |

## Refusals every screen here meets

Said once; the tables in the feature files name only what is particular to them.

| What is different                                                       | The answer                                                                                                                                                                                                                                                                                           | What the person sees                                                                                     | What they can do next                                                                                                                                                            |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The access token ran out                                                | 401 `auth.access_expired`                                                                                                                                                                                                                                                                            | nothing, if the panel refreshes and repeats once                                                         | if the refresh is refused too, sign in again; the half-filled form is the panel's to keep                                                                                        |
| No session, or a broken token                                           | 401                                                                                                                                                                                                                                                                                                  | the sign-in screen                                                                                       | sign in                                                                                                                                                                          |
| No permission for the verb                                              | 403                                                                                                                                                                                                                                                                                                  | the action missing, or a refusal                                                                         | ask whoever manages roles (folder 03-governance)                                                                                                                                 |
| Two-factor policy is `required` and no recent step-up                   | 403 with code `STEP_UP_REQUIRED`                                                                                                                                                                                                                                                                     | a code prompt over the form                                                                              | `POST /me/security/step-up` (01-access), then repeat the same write                                                                                                              |
| Not speaking for the instance (every write of this folder)              | 403 with the area's key: `content.types_are_the_instances`, `content.field_definitions_are_the_instances`, `field_set.sets_are_the_instances`, `taxonomy.vocabularies_are_the_instances`, `spec.forms_are_the_instances`, `layout.templates_are_the_instances`, `sale_rules.rules_are_the_instances` | a plain refusal; it comes before the record is looked up, so it says nothing about whether the id exists | switch `X-Organization` to the root organisation, if they belong to it; otherwise a **dead end** for a tenant's operator                                                         |
| A property the schema does not know, a wrong type, a page out of bounds | 400 `REQUEST_VALIDATION` with `details.fields`                                                                                                                                                                                                                                                       | the message beside the field                                                                             | correct it; nothing was written                                                                                                                                                  |
| An empty PATCH body                                                     | 400                                                                                                                                                                                                                                                                                                  | the same                                                                                                 | change something first, or do not send                                                                                                                                           |
| The content or commerce module is not in this instance                  | 404, the route is not there                                                                                                                                                                                                                                                                          | the menu entry should not be there either                                                                | —                                                                                                                                                                                |
| The network died after the call                                         | no answer                                                                                                                                                                                                                                                                                            | unknown                                                                                                  | **reload before repeating**: no write in this folder takes an `Idempotency-Key`, and a repeated create answers 409 on its key while a repeated group create makes a second group |
| The session ends halfway through a long form                            | 401 on save                                                                                                                                                                                                                                                                                          | the form must survive it                                                                                 | sign in again in place                                                                                                                                                           |

Messages come in the operator's language (`?locale=`, then `Accept-Language`, then their panel
language, then the default). Keys, slugs and field names are Latin in every language, so in a
right-to-left panel each must be set left-to-right by itself, or `hero_image` and its underscore jump.

## Neighbours

- **06-editorial** writes the entries whose shape is decided here, fills spec sheets per entry,
  assigns terms, and applies layout templates.
- **09-catalogue** reads facet and variant fields, and the sale rules of a type.
- **10-promotions-tax-shipping**, **11-order-desk**, **12-buying**, **13-money** read the sale rules.
- **08-engagement** owns forms; a form is also a thing whose fields can be described here, and is
  what an album's lead form or a case type's intake form names.
- **04-instance** owns languages, translations at large, settings and the module switches.
- **03-governance** owns roles, organisations and the audit log.
- **02-people** owns profile fields.

## The files

| File                                               | Told there                                                              |
| -------------------------------------------------- | ----------------------------------------------------------------------- |
| [content-fields.md](content-fields.md)             | making, changing, renaming, retiring and deleting a reusable field      |
| [content-types.md](content-types.md)               | making a type, attaching and ordering fields, its behaviour switches    |
| [field-sets.md](field-sets.md)                     | a named group of members shared by fields and spec keys                 |
| [field-metadata.md](field-metadata.md)             | one description of any field, for whoever renders a form                |
| [sale-rules.md](sale-rules.md)                     | how a type is sold: read, try out, save                                 |
| [taxonomies.md](taxonomies.md)                     | vocabularies, and the public tree                                       |
| [terms.md](terms.md)                               | building, moving, translating and deleting terms, and the category page |
| [spec-forms.md](spec-forms.md)                     | specification sheets as a whole                                         |
| [spec-groups-and-keys.md](spec-groups-and-keys.md) | the sections and questions of a sheet                                   |
| [layout-templates.md](layout-templates.md)         | reusable page shapes                                                    |

## Seen as a product, across the files

1. **Fixed (F-041):** taxonomies and terms, spec forms, layout templates and sale rules now take the caller's reach and refuse a write from one who does not speak for the instance, as types, fields and sets do (`assertSpeaksForTheInstance` in `taxonomy-admin.service.ts`, `term-admin.service.ts`, `spec-admin.service.ts`, `layout-template.service.ts`, `sale-rules/admin.service.ts`).
2. Most writes to the model leave no audit row: creating, attaching, detaching, reordering,
   deactivating and deleting types and fields, and everything about layout templates, are silent;
   taxonomies, specs and sale rules are audited. Checked in the controllers.
3. Few saves in this folder carry a version: sale rules (`updatedAt`) and a type's PATCH (`version`,
   409 `common.changed_since_read`, #95). Both are optional; every other save here, and a type saved
   without `version`, overwrites a colleague without a word. Checked.
4. To decide before a screen is built: one "what uses this" answer for a field, a set, a taxonomy and
   a spec form. Today the refusals say "in use" (sometimes with a number), and never where.
