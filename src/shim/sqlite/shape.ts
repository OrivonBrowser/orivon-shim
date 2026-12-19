// What makes `DatabaseSync`, `StatementSync` and the objects they hand out look
// like the engine's own classes: a call on a stranger fails the way a native
// method does, and the methods are enumerable, as a native class lists them.

/** A native method called on an object that is not one of its own. */
export function illegalInvocation (): TypeError {
  return new TypeError('Illegal invocation')
}

/** Lists `names` among the keys of `prototype`: a `class` body declares its methods hidden, a native class does not. */
export function exposeMethods (prototype: object, names: readonly PropertyKey[]): void {
  for (const name of names) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, name)
    if (descriptor === undefined) continue
    // orivon:locked-global -- `prototype` is the prototype of a class this module defines, never a page global; the descriptor sets every attribute true, as the native class has them
    Object.defineProperty(prototype, name, { value: descriptor.value as unknown, writable: true, enumerable: true, configurable: true })
  }
}
