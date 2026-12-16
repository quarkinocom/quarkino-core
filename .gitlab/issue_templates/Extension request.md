<!--
Title format:  Extension request — <the concept, never the customer>
Labels:        type::task · status::backlog · area::dx · persona::dx
Read first:    docs/modules.md (Rules), docs/extension-points.md (the override ladder, the catalogue)

A project never edits a core file. When a module needs a place to add to or change the core that
the catalogue does not have, this is how it asks for one.
-->

/label ~"type::task" ~"status::backlog" ~"area::dx" ~"persona::dx"

## What the module must do

<!-- The behaviour, in the words of the domain. One paragraph. Not the mechanism. -->

## Where the core decides it today

<!-- The file and the function that own the value, the call or the fact. Real paths, never a guess. -->

## The lowest rung that does it

<!--
Pick the first that is enough (docs/extension-points.md#the-override-ladder):

1. React     — a domain event, after the commit; cannot change the outcome
2. Adjust    — a value filter at a named point; pure, ordered
3. Answer    — a strategy the owner may choose
4. Wrap      — a decorator that calls what it wraps

Say why each lower rung is not enough. Interception and replacement are not offered.
-->

## Why no open point does it

<!-- The points of the catalogue you looked at, by id, and what each lacks. -->

## What the point would hand over, and what it must never

<!--
The payload, the context or the call's signature: ids and the minimum fields.
🔒 Anything personal, secret or tenant-scoped that must stay out of it.
-->

## Who else would use it

<!-- A point is named for a concept. One more module or project that would fill it, or "none known". -->

## Acceptance

- [ ] The point is in the catalogue: `<owner>.<subject>.<act>`, `experimental`, with its `since`.
- [ ] A contract test names it and fails when the core stops calling it.
- [ ] The fixture module fills it from outside `src/`, with the owning module on and off.
