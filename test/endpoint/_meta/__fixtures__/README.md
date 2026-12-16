# Meta-test fixtures

Files that deliberately break the conventions `../conventions.test.ts` enforces, so the
checker can be proved to _fail_ rather than merely to pass.

They are `.txt`, not `.test.ts`, so the normal glob never collects them and the suite is
never red because of a fixture. `conventions.test.ts` reads them as text and asserts the
verdict programmatically.
