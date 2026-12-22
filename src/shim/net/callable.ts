// Node's `net.Server`, `net.Socket` and `http.Server` are functions: each is called with or without `new`, and old code
// calls one on an object that inherits from it (`net.Server.call(this)`). A class takes neither, so what the module
// exports is the class behind a proxy that does.

type Constructor = abstract new (...args: never[]) => object

/**
 * `Class` as Node's function of the same name. `argumentsFor` turns what a program passes into what the class is
 * constructed with (a listen function, for a server).
 */
export function callable<T extends Constructor> (Class: T, argumentsFor: (args: unknown[]) => unknown[] = (args) => args): T {
  const make = (args: unknown[], newTarget: Function): object => Reflect.construct(Class, argumentsFor(args), newTarget) as object
  const exported: T = new Proxy(Class, {
    construct: (_target, args, newTarget) => make(args, newTarget),
    apply: (_target, self: unknown, args: unknown[]) => {
      if (!(self instanceof Class)) return make(args, Class)
      // `Server.call(this)` of an inheriting constructor: the object in hand gets what a constructed one would have.
      Object.defineProperties(self, Object.getOwnPropertyDescriptors(make(args, (Object.getPrototypeOf(self) as { constructor: Function }).constructor)))
      return undefined
    }
  })
  Object.defineProperty(Class.prototype, 'constructor', { value: exported, writable: true, configurable: true })
  return exported
}
