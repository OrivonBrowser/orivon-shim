// `getPublicKey` of a platform private key: its public half is computed from the material and imported again.

import { Buffer } from 'buffer'
import { createPrivateKey, createPublicKey } from '../crypto-key-object.js'
import { notSupportedError } from './errors.js'
import { keyFacts, type Material } from './keys.js'
import { platform, platformImport } from './platform.js'
import type { NormalizedAlgorithm } from './registry.js'

export function privateKeyObject (material: Material): ReturnType<typeof createPrivateKey> {
  if (material.format === 'jwk') return createPrivateKey({ key: material.data, format: 'jwk' })
  return createPrivateKey({ key: Buffer.from(material.data as Uint8Array), format: 'der', type: 'pkcs8' })
}

export async function publicKeyOf (key: CryptoKey, known: Material | undefined, usages: readonly KeyUsage[]): Promise<CryptoKey> {
  const { extractable, algorithm } = keyFacts(key)
  let material = known
  if (material === undefined) {
    if (!extractable) throw notSupportedError('getPublicKey needs a private key made by this crypto.subtle, or an extractable one')
    material = { format: 'pkcs8', data: new Uint8Array(await platform().exportKey('pkcs8', key)) }
  }
  const spki = (createPublicKey(privateKeyObject(material)) as unknown as { export: (options: object) => unknown }).export({ format: 'der', type: 'spki' }) as Uint8Array
  return await platformImport('spki', new Uint8Array(spki), { ...algorithm }, true, usages)
}
