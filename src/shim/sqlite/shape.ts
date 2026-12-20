// What makes `DatabaseSync`, `StatementSync` and the objects they hand out look
// like the engine's own classes: a call on a stranger fails the way a native
// method does, and the methods are enumerable, as a native class lists them.

import { codedError } from '../node-errors.js'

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

/** Node's refusal of a call to a constructor that must be constructed. */
export function constructCallRequired (): TypeError & { code: string } {
  return codedError(TypeError, 'ERR_CONSTRUCT_CALL_REQUIRED', 'Cannot call constructor without `new`')
}

/** Node's refusal of a construction that only the module itself may make. */
export function illegalConstructor (): Error & { code: string } {
  return codedError(Error, 'ERR_ILLEGAL_CONSTRUCTOR', 'Illegal constructor')
}

/**
 * The public constructor of a class this module keeps to itself, shaped as the engine's own constructors are: a function
 * with no source, `length` 0, own `arguments` and `caller` that are `null`, and `prototype` after them, which is the
 * class's own prototype, so its instances are made by the class and answer to `instanceof`. `construct` receives the
 * arguments and `new.target` (`undefined` for a call) and answers the instance; a subclass or a `Reflect.construct` that
 * names another `new.target` reaches it with that one.
 */
export function nativeConstructor<Constructor extends object> (name: string, prototype: object, construct: (args: unknown[], newTarget: object | undefined) => object): Constructor {
  // A bound function has no own `prototype`, so the keys can be given in the order a native constructor has them.
  const behind = function (this: unknown, ...args: unknown[]): object {
    return construct(args, new.target as object | undefined)
  }
  behind.prototype = prototype
  const constructor = behind.bind(undefined)
  Object.defineProperty(constructor, 'name', { value: name })
  // orivon:locked-global -- `constructor` is a function this module builds, never a page global; a native constructor's own `arguments` is null and read-only
  Object.defineProperty(constructor, 'arguments', { value: null, writable: false, enumerable: false, configurable: false })
  // orivon:locked-global -- `constructor` is a function this module builds, never a page global; a native constructor's own `caller` is null and read-only
  Object.defineProperty(constructor, 'caller', { value: null, writable: false, enumerable: false, configurable: false })
  // orivon:locked-global -- `constructor` is a function this module builds, never a page global; a native constructor's `prototype` is writable and cannot be configured
  Object.defineProperty(constructor, 'prototype', { value: prototype, writable: true, enumerable: false, configurable: false })
  // orivon:locked-global -- `prototype` is the prototype of a class this module defines, never a page global; a native prototype's `constructor` is writable and configurable but not enumerable
  Object.defineProperty(prototype, 'constructor', { value: constructor, writable: true, enumerable: false, configurable: true })
  return constructor as unknown as Constructor
}
