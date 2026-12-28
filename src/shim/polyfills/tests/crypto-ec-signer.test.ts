// `elliptic`'s ECDSA signer has a published fault and no fixed version. The package is here for ECDH
// (../crypto-ecdh.ts), and as part of `crypto-browserify`, whose own signing `crypto` replaces (../crypto.ts).

import { describe, expect, it } from 'vitest'
import { createSign, Sign } from '../crypto-signature.js'
import { sign } from '../crypto-sign-oneshot.js'
import crypto from '../crypto.js'

describe('signing', () => {
  it('is the shim\'s own, never crypto-browserify\'s, which signs through elliptic', () => {
    expect(crypto.createSign).toBe(createSign)
    expect(crypto.Sign).toBe(Sign)
    expect(crypto.sign).toBe(sign)
  })
})
