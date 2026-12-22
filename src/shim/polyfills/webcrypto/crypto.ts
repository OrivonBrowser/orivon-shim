// `crypto.webcrypto`: Node's `Crypto`, over the platform's random numbers and this folder's `SubtleCrypto`.

import { codedError } from '../../node-errors.js'
import { subtle, type SubtleCrypto } from './subtle.js'
import { requiredArguments } from './webidl.js'

const TOKEN = Symbol('crypto')

export class Crypto {
  constructor (token?: symbol) {
    if (token !== TOKEN) throw codedError(TypeError, 'ERR_ILLEGAL_CONSTRUCTOR', 'Illegal constructor')
  }

  get subtle (): SubtleCrypto {
    guard(this)
    return subtle
  }

  get [Symbol.toStringTag] (): string { return 'Crypto' }

  getRandomValues<T extends ArrayBufferView> (array: T): T {
    guard(this)
    requiredArguments(arguments.length, 1, "Failed to execute 'getRandomValues' on 'Crypto'")
    return globalThis.crypto.getRandomValues(array as unknown as Uint8Array<ArrayBuffer>) as unknown as T
  }

  randomUUID (): string {
    guard(this)
    return globalThis.crypto.randomUUID()
  }
}

// A bundler may rename a class that shares its name with another binding; Node's name is what an app reads.
Object.defineProperty(Crypto, 'name', { value: 'Crypto' })

export const webcrypto = new Crypto(TOKEN)

function guard (self: unknown): void {
  if (self !== webcrypto) throw codedError(TypeError, 'ERR_INVALID_THIS', 'Value of "this" must be of type Crypto')
}
