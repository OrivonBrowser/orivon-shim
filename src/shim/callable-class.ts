// Node writes `net.Socket`, `http.Server` and the rest of these as functions, so a program calls them without `new`,
// and `X.call(this, …)` under `util.inherits` builds on `this`. Here they are classes: `callable` puts that function in
// front of one, and `adoptable` is what the class at the root of its chain extends.

type Constructor = new (...args: any[]) => object

/** The object a `X.call(this)` under way builds on, and the class that is being constructed for it. */
let adopting: { readonly target: object, readonly via: Function } | undefined

/** `Root`, a function such as `EventEmitter` or `Duplex`, as the base of a class that `callable` wraps. */
export function adoptable<R extends Constructor> (Root: R): R {
  const root = Root as unknown as (this: object, ...args: unknown[]) => void
  function Base (this: object, ...args: unknown[]): object {
    const adopted = adopting !== undefined && new.target === adopting.via
    const target = adopted ? adopting!.target : this
    if (adopted) adopting = undefined
    root.apply(target, args)
    return target
  }
  Base.prototype = Root.prototype
  Object.setPrototypeOf(Base, Root)
  return Base as unknown as R
}

/**
 * `Class` as Node's function: `X()`, `new X()`, `class extends X` and `X.call(this)` under `util.inherits` build what
 * `new Class()` builds, and `name`, `length` and `prototype` are Node's. `map` turns Node's arguments into the class's.
 */
export function callable<C extends Constructor> (Class: C, name: string, length: number, map: (args: unknown[]) => unknown[] = (args) => args): C {
  const made = function (this: unknown, ...given: unknown[]): unknown {
    const args = map(given)
    if (new.target !== undefined) return Reflect.construct(Class, args, new.target)
    if (!(this instanceof made)) return Reflect.construct(Class, args, made)
    const previous = adopting
    adopting = { target: this as object, via: Class }
    try {
      return Reflect.construct(Class, args, Class)
    } finally {
      adopting = previous
    }
  }
  const statics = Reflect.ownKeys(Class).filter((key) => key !== 'prototype' && key !== 'length' && key !== 'name')
  // orivon:locked-global -- `made` is the callable class built here, never a page global
  Object.defineProperties(made, Object.fromEntries(statics.map((key) => [key, Object.getOwnPropertyDescriptor(Class, key)!])))
  Object.setPrototypeOf(made, Object.getPrototypeOf(Class) as object)
  made.prototype = Class.prototype as never
  // orivon:locked-global -- the prototype of a class of the shim's own; writable and configurable
  Object.defineProperty(Class.prototype, 'constructor', { value: made, writable: true, configurable: true })
  Object.defineProperty(made, 'name', { value: name, configurable: true })
  Object.defineProperty(made, 'length', { value: length, configurable: true })
  return made as unknown as C
}
