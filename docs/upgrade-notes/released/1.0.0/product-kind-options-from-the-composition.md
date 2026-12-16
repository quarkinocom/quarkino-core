---
kind: module
action: none
---

A choice field may take its options from a list a module offers instead of storing them: its config
names the list (`optionsFrom`) and holds no `options`. Commerce offers one, `commerce.order.lineKind`:
the kinds of thing this instance sells, its own three and each kind an enabled module contributes.

A shop installed from this release has its **Product kind** field (`product_kind`) on that list, so
a module's kind can be chosen in the product editor while the module is on. **A shop installed
earlier keeps the three options its field stored**, and a module's kind is then refused by the
editor. To move it, edit the field once:

`PATCH /admin/content-fields/{id}` with `{ "config": { "optionsFrom": "commerce.order.lineKind" } }`

No stored value changes: a product's kind is stored under the same name either way. A product whose
kind belongs to a module that is switched off keeps its value; the editor does not offer that kind
and refuses a write that sets it, until the module is back.

For a module author:

- `contributes.fieldOptionSources` takes `defineFieldOptionSource({ id, since, description, options })`.
  The id is `<your unit>.<subject>.<noun>`; a source named after another unit stops the boot.
- A field that names a source cannot also be a catalogue filter (`facet`), and its option labels are
  the source's own: they are not translated through the field's definition.
