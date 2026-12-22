// The names of each Node module that this shim does not build, which its default export answers with a stand-in
// that throws by name. Every other name the module lacks reads `undefined`, as on Node's.
// Do not edit: rewrite with ORIVON_WRITE_SHIM_REFUSALS=1 npx vitest run src/shim/tests/refused-names.test.ts

export const REFUSED_NAMES: Readonly<Record<string, readonly string[]>> = {
  child_process: ['_forkChild'],
  dgram: ['_createSocketHandle'],
  net: ['_createServerHandle'],
  sqlite: ['Session']
}
