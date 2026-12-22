// Argon2 as Node's `subtle` takes it (lib/internal/crypto/argon2.js, MIT): a key imported as `raw-secret`,
// derived from only, with the salt and the costs in the parameters. Over `@noble/hashes`, which gives the page
// back to its event loop between slices of the work.

import { argon2dAsync, argon2iAsync, argon2idAsync } from '@noble/hashes/argon2.js'
import { cannotImport, operationError } from './errors.js'
import { registerAlgorithm } from './registry.js'
import { genericSecret } from './secret.js'

const MAX_UINT32 = 2 ** 32 - 1

for (const [name, derive] of [['Argon2d', argon2dAsync], ['Argon2i', argon2iAsync], ['Argon2id', argon2idAsync]] as const) {
  registerAlgorithm(name, {
    importKey: (format, keyData, _algorithm, extractable, usages) => {
      if (format !== 'raw-secret') throw cannotImport(name, format)
      return genericSecret(name, new Uint8Array(keyData as Uint8Array), extractable, usages)
    },
    deriveBits: async (algorithm, key, length) => {
      if (length === null) throw operationError('length cannot be null')
      if (length % 8 !== 0) throw operationError('length must be a multiple of 8')
      if (length < 32) throw operationError('length must be >= 32')
      try {
        const nonce = algorithm.nonce as Uint8Array
        if (nonce.length < 8) throw new RangeError('nonce must be at least 8 bytes')
        return await derive(key.material as Uint8Array, nonce, {
          t: algorithm.passes as number,
          m: algorithm.memory as number,
          p: algorithm.parallelism as number,
          dkLen: length / 8,
          key: (algorithm.secretValue as Uint8Array | undefined) ?? new Uint8Array(0),
          personalization: (algorithm.associatedData as Uint8Array | undefined) ?? new Uint8Array(0),
          version: 0x13,
          maxmem: MAX_UINT32
        })
      } catch (cause) {
        throw operationError('The operation failed for an operation-specific reason', cause)
      }
    },
    keyLength: () => null
  })
}
