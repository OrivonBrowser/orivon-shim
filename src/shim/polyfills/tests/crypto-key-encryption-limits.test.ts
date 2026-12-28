// What an encrypted PKCS#8 key may ask of the key derivation: OpenSSL takes the cipher's own key length and a count of
// iterations that fits a 32-bit signed integer, and refuses the rest before it derives anything.

import * as node from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { childrenOf, integer, octetString, parseAsn1, sequence, type Asn1 } from '../crypto-asn1.js'

/** The derivations started, by whichever of the two the page has. */
const derived = vi.hoisted(() => ({ count: 0 }))

vi.mock('crypto-browserify', async (importOriginal) => {
  const actual = (await importOriginal<{ default: Record<string, (...args: unknown[]) => unknown> }>()).default
  return { default: { ...actual, pbkdf2Sync: (...args: unknown[]) => { derived.count++; return actual.pbkdf2Sync!(...args) } } }
})
vi.mock('../../crypto-engine/keys-mac.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../crypto-engine/keys-mac.js')>()
  return { ...actual, pbkdf2Derive: (...args: Parameters<typeof actual.pbkdf2Derive>) => { derived.count++; return actual.pbkdf2Derive(...args) } }
})

const shim = (await import('../crypto.js')).default

const { privateKey } = node.generateKeyPairSync('ed25519')
const sealed = privateKey.export({ type: 'pkcs8', format: 'der', cipher: 'aes-256-cbc', passphrase: 'x' })

/** The element again, from its tag and content (none here is as long as 65536 bytes). */
function whole ({ tag, content }: Asn1): Uint8Array {
  const length = content.length < 128 ? [content.length] : content.length < 256 ? [0x81, content.length] : [0x82, content.length >> 8, content.length & 0xff]
  return Buffer.from([tag, ...length, ...content])
}

/** `sealed` with its PBKDF2 parameters naming `iterations` and, when given, `keyLength`. */
function asking (iterations: bigint, keyLength?: bigint): Buffer {
  const [algorithm, data] = childrenOf(parseAsn1(sealed))
  const [scheme, parameters] = childrenOf(algorithm!)
  const [kdf, encryption] = childrenOf(parameters!)
  const [kdfId, kdfParameters] = childrenOf(kdf!)
  const [salt, , prf] = childrenOf(kdfParameters!)
  const fields = [octetString(salt!.content), integer(iterations), ...(keyLength === undefined ? [] : [integer(keyLength)]), whole(prf!)]
  return Buffer.from(sequence(sequence(whole(scheme!), sequence(sequence(whole(kdfId!), sequence(...fields)), whole(encryption!))), whole(data!)))
}

const open = (api: typeof node, key: Buffer): unknown => api.createPrivateKey({ key, format: 'der', type: 'pkcs8', passphrase: 'x' }).asymmetricKeyType
const iterations = 2048n

beforeEach(() => { derived.count = 0 })

describe('the parameters of an encrypted private key', () => {
  it('opens one that names the cipher\'s own key length', () => {
    for (const api of [node, shim as unknown as typeof node]) expect(open(api, asking(iterations, 32n))).toBe('ed25519')
  })

  it.each([
    ['a shorter key length', asking(iterations, 16n)],
    ['a longer key length', asking(iterations, 64n)],
    ['no iterations', asking(0n)],
    ['more iterations than a signed 32-bit integer holds', asking(1n << 31n)]
  ])('refuses %s before deriving anything, as Node does', (_label, key) => {
    for (const api of [node, shim as unknown as typeof node]) expect(() => open(api, key)).toThrow()
    expect(derived.count).toBe(0)
  })
})
