// Which objects are `vm` contexts, for a module that has to ask without loading the context engine: `worker_threads`
// asks in `moveMessagePortToContext`, and importing vm-context.ts there would put the engine and its parser into every
// thread's runtime. vm.ts registers the engine's own lookup as it loads; where `vm` was never loaded nothing is a context.

let lookup: ((object: unknown) => unknown) | undefined

/** Called by vm.ts with the engine's registry lookup. */
export function registerContextLookup (contextRecordOf: (object: unknown) => unknown): void {
  lookup = contextRecordOf
}

/** Whether `object` was made a context by `vm.createContext` in this realm. */
export function isRegisteredContext (object: unknown): boolean {
  return lookup !== undefined && lookup(object) !== undefined
}
