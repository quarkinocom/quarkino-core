import type { RowFactoryKit } from "../../../helpers/leakage/kit.js";

/**
 * The sample module's leakage kit (M72 T72.7): a factory for its one scoped
 * table, colocated with the module as a first-party module's kit is with its
 * test helpers. The matrix's rule (`factoryGaps`) asks for it by the model's
 * name and owner.
 *
 * It is never called: there is no table to write to until M73 gives a module
 * its own schema, and a factory that pretended otherwise would be the one
 * place the fixture claimed more than it proves.
 */
export const SAMPLE_ROW_FACTORIES: RowFactoryKit = {
  SampleProbe: () =>
    Promise.reject(new Error("SampleProbe has no table: a module's own schema arrives with M73.")),
};
