// Modular exponentiation of numbers given as bytes, for the Diffie-Hellman that no `EVP_PKEY` carries (a modulus and
// a generator of the caller's own).

import { keysEngine, type Scope } from './keys-engine.js'

/** `BN_FLG_CONSTTIME`. */
const CONSTANT_TIME = 4

function number (scope: Scope, bytes: Uint8Array): number {
  const { x } = scope
  return scope.own('BN_bin2bn', x.BN_bin2bn!(scope.bytes(bytes), bytes.length, 0), x.BN_clear_free!)
}

/** `base ^ exponent mod modulus`, as long as the modulus. The modulus is odd (Montgomery's arithmetic takes no other). */
export function modPow (base: Uint8Array, exponent: Uint8Array, modulus: Uint8Array): Uint8Array {
  return keysEngine().with((scope) => {
    const { x } = scope
    const context = scope.own('BN_CTX_new', x.BN_CTX_new!(), x.BN_CTX_free!)
    const result = scope.own('BN_new', x.BN_new!(), x.BN_clear_free!)
    const secret = number(scope, exponent)
    x.BN_set_flags!(secret, CONSTANT_TIME)
    scope.ok('BN_mod_exp_mont_consttime', x.BN_mod_exp_mont_consttime!(result, number(scope, base), secret, number(scope, modulus), context, 0))
    const out = scope.room(modulus.length)
    if (x.BN_bn2binpad!(result, out, modulus.length) !== modulus.length) scope.fail('BN_bn2binpad')
    return scope.engine.copy(out, modulus.length)
  })
}
