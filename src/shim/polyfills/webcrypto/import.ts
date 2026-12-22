// `importKey` with the algorithm already normalized, which `deriveKey`, `unwrapKey` and `encapsulateKey` end in.

import { implementationFor } from './dispatch.js'
import { cannotImport, syntaxError } from './errors.js'
import { keyFacts, shimKey } from './keys.js'
import { platformImport } from './platform.js'
import type { KeyRecord, NormalizedAlgorithm, ShimKeyFormat } from './registry.js'
import { genericSecret } from './secret.js'
import type { AlgorithmImplementation } from './registry.js'

export function nonEmpty (type: string, usages: readonly KeyUsage[], doing: 'creating a key' | 'importing'): void {
  if (type === 'public' || usages.length > 0) return
  throw syntaxError(doing === 'creating a key' ? 'Usages cannot be empty when creating a key.' : `Usages cannot be empty when importing a ${type} key.`)
}

export const wrapShim = (record: KeyRecord, implementation: AlgorithmImplementation): CryptoKey => shimKey({ record, implementation })

export async function importNormalized (format: ShimKeyFormat, data: Uint8Array | JsonWebKey, algorithm: NormalizedAlgorithm, extractable: boolean, usages: readonly KeyUsage[]): Promise<CryptoKey> {
  const implementation = implementationFor(algorithm, { format, data })
  let key: CryptoKey
  if (implementation !== undefined) {
    if (implementation.importKey === undefined) throw cannotImport(algorithm.name, format)
    key = wrapShim(await implementation.importKey(format, data, algorithm, extractable, [...new Set(usages)]), implementation)
  } else {
    if (algorithm.name === 'HKDF' || algorithm.name === 'PBKDF2') {
      // Node's own checks and messages, which the platform words otherwise.
      if (format !== 'raw' && format !== 'raw-public' && format !== 'raw-secret') throw cannotImport(algorithm.name, format)
      genericSecret(algorithm.name, data as Uint8Array, extractable, usages)
    }
    key = await platformImport(format, data, algorithm, extractable, usages)
  }
  const made = keyFacts(key)
  nonEmpty(made.type, made.usages, 'importing')
  return key
}
