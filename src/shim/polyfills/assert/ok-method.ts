// `Assert.prototype.ok`: a function of its own, as Node keeps it apart from the module's callable `ok`. Its name is set
// after it is made: a bundler renames a function expression whose name another top-level binding of the bundle holds
// (equality.ts's `ok`), so a name written in the source reads `ok2` in the bundle, whatever file the function is in.

import { innerOk } from './equality.js'

function method (...args: unknown[]): void {
  innerOk(method, args.length, args[0], args[1])
}
Object.defineProperty(method, 'name', { value: 'ok', configurable: true })

export const okMethod: (...args: unknown[]) => void = method
