// `vm.constants`: the two symbols a `vm` option takes in place of a value, in an object as Node's is: frozen, with no
// prototype, holding them in this order. Neither is registered with `Symbol.for`, as Node's are not.

/** `importModuleDynamically` set to this asks for the main context's loader. */
export const USE_MAIN_CONTEXT_DEFAULT_LOADER: unique symbol = Symbol('vm_dynamic_import_main_context_default')

/** `createContext(vm.constants.DONT_CONTEXTIFY)` makes a context with an ordinary global object and returns it. */
export const DONT_CONTEXTIFY: unique symbol = Symbol('vm_context_no_contextify')

export const constants = Object.freeze(Object.assign(Object.create(null) as Record<string, symbol>, {
  USE_MAIN_CONTEXT_DEFAULT_LOADER,
  DONT_CONTEXTIFY
})) as Readonly<{ USE_MAIN_CONTEXT_DEFAULT_LOADER: typeof USE_MAIN_CONTEXT_DEFAULT_LOADER, DONT_CONTEXTIFY: typeof DONT_CONTEXTIFY }>
