// The binding of a native add-on whose package has no other way, for code of the page that requires the package at its top
// and may never call it: each function throws when it is called, naming the package, and nothing throws as it loads. A
// package that is asked for inside a `try` with a JavaScript way behind it must not get this one: it would never take it.

import { refuseShim } from '../errors.js'

export function deferredAddon (name: string): object {
  return new Proxy({}, {
    get: (_target, member) => {
      if (typeof member === 'symbol' || member === '__esModule' || member === 'then') return undefined
      return () => {
        throw refuseShim(`${name}.${member}`, 'not-applicable', `${member} of ${name} is not available: it is a native add-on, which a page does not load.`)
      }
    }
  })
}
