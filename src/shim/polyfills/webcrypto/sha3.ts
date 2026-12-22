// SHA-3 and cSHAKE, over `@noble/hashes`. Node takes cSHAKE only with an empty function name and
// customization, where it is SHAKE (the dictionary refuses the others).

import { sha3_256, sha3_384, sha3_512, shake128, shake256 } from '@noble/hashes/sha3.js'
import { registerAlgorithm } from './registry.js'

for (const [name, hash] of [['SHA3-256', sha3_256], ['SHA3-384', sha3_384], ['SHA3-512', sha3_512]] as const) {
  registerAlgorithm(name, { digest: (_algorithm, data) => hash(data) })
}

for (const [name, shake] of [['cSHAKE128', shake128], ['cSHAKE256', shake256]] as const) {
  registerAlgorithm(name, {
    digest: (algorithm, data) => {
      const length = (algorithm.length as number) / 8
      return length === 0 ? new Uint8Array(0) : shake(data, { dkLen: length })
    }
  })
}
