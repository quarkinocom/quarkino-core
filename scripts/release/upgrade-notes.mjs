// The release job's upgrade-notes plugin (M74 T74.3), as `.releaserc.json`
// names it. semantic-release loads a plugin with a bare `import()`, which
// cannot read TypeScript; tsx's loader can, and the logic stays in
// upgrade-notes.ts, typed and shared with `release:hygiene`.
import { tsImport } from "tsx/esm/api";

const { generateNotes } = await tsImport("./upgrade-notes.ts", import.meta.url);

export { generateNotes };
