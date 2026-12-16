import { NO, retained, scoped } from "../../../../src/data/models/classify.js";
import type { ModelDeclaration } from "../../../../src/data/models/define.js";

/**
 * The sample module's one table (M72 T72.7): a probe an organisation owns.
 *
 * A declaration and nothing else. There is no `sample_probes` table, because
 * the schema is one file until M73 splits it by module, so what this fixture
 * proves is the rule and not a row: `test/contract/model-slots.test.ts` holds
 * it to the same guards as a first-party module's models, against the schema's
 * model list with `SampleProbe` added. Written as a literal rather than through
 * `defineModel`, so the guards, not the import, are what refuse a broken one.
 */
export const SAMPLE_PROBE: ModelDeclaration = {
  model: "SampleProbe",
  scope: scoped(),
  personalData: NO,
  retention: retained(
    "a probe is configuration an operator wrote, and is kept until they delete it",
  ),
};

export const SAMPLE_MODELS: readonly ModelDeclaration[] = [SAMPLE_PROBE];
