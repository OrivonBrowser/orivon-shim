// `Assert.prototype.ok`: a function of its own, as Node keeps it apart from the module's callable `ok`. It sits in a
// file where no other binding is called `ok`, so that a bundler never has to rename the function that carries the name.

import { innerOk } from './equality.js'

export const okMethod: (...args: unknown[]) => void = function ok (...args: unknown[]): void {
  innerOk(okMethod, args.length, args[0], args[1])
}
