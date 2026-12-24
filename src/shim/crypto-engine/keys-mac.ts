// HMAC and the key derivations over the key engine. Node's argument checks and errors are the callers', in
// ../polyfills/; what arrives here has passed them.

import { keysEngine, freshKeysEngine, type Scope } from './keys-engine.js'

let dropped: FinalizationRegistry<number> | undefined

/** A running HMAC. `digest` spends it and wipes its key. */
export class HmacContext {
  private constructor (private pointer: number) {}

  static create (digest: string, key: Uint8Array): HmacContext {
    const engine = keysEngine()
    const made = engine.with((scope) => {
      const { x } = scope
      const mac = scope.own('EVP_MAC_fetch', x.EVP_MAC_fetch!(0, scope.text('HMAC'), 0), x.EVP_MAC_free!)
      // The context keeps a reference to the algorithm, and outlives the scope.
      const context = x.EVP_MAC_CTX_new!(mac) >>> 0
      if (context === 0) scope.fail('EVP_MAC_CTX_new')
      if (x.EVP_MAC_init!(context, scope.bytes(key), key.length, scope.params([['digest', digest]])) !== 1) {
        x.EVP_MAC_CTX_free!(context)
        scope.fail('EVP_MAC_init')
      }
      return new HmacContext(context)
    })
    if (typeof FinalizationRegistry === 'function') {
      dropped ??= new FinalizationRegistry((pointer) => { keysEngine().exports.EVP_MAC_CTX_free!(pointer) })
      dropped.register(made, made.pointer, made)
    }
    return made
  }

  update (data: Uint8Array): void {
    keysEngine().with((scope) => { scope.ok('EVP_MAC_update', scope.x.EVP_MAC_update!(this.pointer, scope.bytes(data), data.length)) })
  }

  digest (): Uint8Array {
    const engine = keysEngine()
    try {
      return engine.with((scope) => scope.output(64, 'EVP_MAC_final', (out, length) => scope.x.EVP_MAC_final!(this.pointer, out, length, 64)))
    } finally {
      dropped?.unregister(this)
      engine.exports.EVP_MAC_CTX_free!(this.pointer)
      this.pointer = 0
    }
  }
}

/** A key this long, or a working memory this large, is one the page does not try to allocate. */
const MOST_OUTPUT = 2 ** 29
const MOST_WORK = 2 ** 31

function checkRoom (length: number, work = 0): void {
  if (length >= MOST_OUTPUT || work >= MOST_WORK) throw new RangeError(`Array buffer allocation failed: a derivation of ${String(length)} bytes over ${String(work)} bytes of memory`)
}

function derive (scope: Scope, name: string, params: Parameters<Scope['params']>[0], length: number): Uint8Array {
  const { x } = scope
  const kdf = scope.own('EVP_KDF_fetch', x.EVP_KDF_fetch!(0, scope.text(name), 0), x.EVP_KDF_free!)
  const context = scope.own('EVP_KDF_CTX_new', x.EVP_KDF_CTX_new!(kdf), x.EVP_KDF_CTX_free!)
  const out = scope.room(length)
  scope.ok('EVP_KDF_derive', x.EVP_KDF_derive!(context, out, length, scope.params(params)))
  return scope.engine.copy(out, length)
}

export function pbkdf2Derive (digest: string, password: Uint8Array, salt: Uint8Array, iterations: number, length: number): Uint8Array {
  checkRoom(length)
  // `pkcs5` leaves out SP 800-132's lower bounds, which Node does not apply.
  return keysEngine().with((scope) => derive(scope, 'PBKDF2', [['digest', digest], ['pass', password], ['salt', salt], ['iter', iterations], ['pkcs5', 1]], length))
}

export function hkdfDerive (digest: string, key: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Uint8Array {
  return keysEngine().with((scope) => derive(scope, 'HKDF', [['digest', digest], ['key', key], ['salt', salt], ['info', info]], length))
}

/** In an instance of its own: scrypt and argon2 take tens of megabytes, which the page's instance would keep. */
export function scryptDerive (password: Uint8Array, salt: Uint8Array, N: number, r: number, p: number, length: number): Uint8Array {
  checkRoom(length, 128 * r * (N + p))
  return freshKeysEngine().with((scope) => {
    const out = scope.room(length)
    // The cost has been checked against the caller's `maxmem`, so the library's own bound is left open.
    scope.ok('EVP_PBE_scrypt_ex', scope.x.EVP_PBE_scrypt_ex!(
      scope.bytes(password), password.length, scope.bytes(salt), salt.length, BigInt(N), BigInt(r), BigInt(p), 0xffff_ffffn, out, length, 0, 0
    ))
    return scope.engine.copy(out, length)
  })
}

export interface Argon2Input {
  readonly message: Uint8Array
  readonly nonce: Uint8Array
  readonly secret: Uint8Array
  readonly associatedData: Uint8Array
  readonly parallelism: number
  readonly memory: number
  readonly passes: number
  readonly tagLength: number
}

export function argon2Derive (type: 'argon2d' | 'argon2i' | 'argon2id', input: Argon2Input): Uint8Array {
  checkRoom(input.tagLength, 1024 * input.memory)
  return freshKeysEngine().with((scope) => derive(scope, type.toUpperCase(), [
    ['pass', input.message], ['salt', input.nonce], ['secret', input.secret], ['ad', input.associatedData],
    ['threads', 1], ['lanes', input.parallelism], ['memcost', input.memory], ['iter', input.passes]
  ], input.tagLength))
}
