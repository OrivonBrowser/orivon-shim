// The address a utility process has of itself. Its Worker starts from a `blob:` script (utility.ts), so the address
// the engine holds for the Worker, and resolves every relative address against, is the blob's, which leads nowhere.
// `takeSiteAddress` gives the Worker's scope the address of the site's script it runs, as a Worker started from that
// script has it: `location`, and each member of the scope that takes an address (`fetch`, `importScripts`, `Request`,
// `XMLHttpRequest`, `Worker`, `WebSocket`, `EventSource`) resolves a relative one against it.
//
// What a script reads of itself needs none of this: the site's script and every bundle it loads are loaded by their
// own addresses, so `import.meta.url` and a relative `import()` in one are the site's whatever the Worker started from.

/** The members of the scope whose first argument is an address. Each is a function, or a class made with `new`. */
const TAKES_AN_ADDRESS = ['fetch', 'Request', 'Worker', 'WebSocket', 'EventSource'] as const

/** What a Worker's `location` answers, for `url`. Its text is `href`, and `toString` is no field of it, as of the platform's. */
function locationOf (url: URL): object {
  const { href, origin, protocol, host, hostname, port, pathname, search, hash } = url
  return Object.freeze(Object.assign(Object.create({ toString: () => href }) as object, { href, origin, protocol, host, hostname, port, pathname, search, hash }))
}

/**
 * Makes `script`, the absolute address of the site's script the Worker runs, the address `scope` has of itself. A
 * scope that already has it, a Worker started from the script itself, is left as it is.
 */
export function takeSiteAddress (scope: Record<string, unknown>, script: string): void {
  if ((scope.location as { href?: unknown } | undefined)?.href === script) return
  const base = new URL(script)

  /** A relative address, made whole. An address that is whole already, or one no base makes whole, or a value that is no text, passes as it came: the function it was given to reads or refuses it as it always did. */
  const whole = (address: unknown): unknown => {
    return typeof address === 'string' && !URL.canParse(address) && URL.canParse(address, base) ? new URL(address, base).href : address
  }
  /** `target` given the argument at `index` whole (every argument, where none is named), called or made with `new`. It stays the function or class it was to everything else that reads it. */
  const given = <T extends object>(target: T, index?: number): T => {
    const fix = (args: unknown[]): unknown[] => args.map((arg, at) => index === undefined || at === index ? whole(arg) : arg)
    return new Proxy(target, {
      apply: (call, self, args) => Reflect.apply(call as unknown as (...rest: unknown[]) => unknown, self, fix(args)) as never,
      construct: (made, args, newTarget) => Reflect.construct(made as unknown as new (...rest: unknown[]) => object, fix(args), newTarget)
    })
  }

  // As the platform's own `location` is, an app can put another in its place.
  Object.defineProperty(scope, 'location', { value: locationOf(base), writable: true, enumerable: true, configurable: true })
  for (const name of TAKES_AN_ADDRESS) {
    const member = scope[name]
    if (typeof member === 'function') scope[name] = given(member, 0)
  }
  if (typeof scope.importScripts === 'function') scope.importScripts = given(scope.importScripts)
  const requests = (scope.XMLHttpRequest as { prototype?: { open?: unknown } } | undefined)?.prototype
  if (typeof requests?.open === 'function') requests.open = given(requests.open, 1)
}
