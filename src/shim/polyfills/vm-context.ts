// `vm` contexts. A context of its own needs a second realm, so every call that
// makes or enters one refuses by name.

import { refuseShim } from '../errors.js'

export function noContext (api: string): Error {
  return refuseShim(`vm.${api}`, 'unimplemented',
    `vm.${api} runs code in a context of its own, which needs a second JavaScript realm; ` +
    'vm.runInThisContext and vm.compileFunction run in the page\'s own context')
}

export function isContext (_object: unknown): boolean {
  return false
}

export function createContext (): never { throw noContext('createContext') }
export function runInContext (): never { throw noContext('runInContext') }
export function runInNewContext (): never { throw noContext('runInNewContext') }
