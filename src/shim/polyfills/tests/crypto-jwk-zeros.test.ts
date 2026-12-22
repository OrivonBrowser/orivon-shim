// A JWK RSA number that begins with zero bytes: Node reads it and Chromium's Web Crypto does not, so the shim strips the
// zeros before the platform sees it. Beside Node; the platform stand-in here is Node's, so what it is handed is what is checked.

import { createPrivateKey as nodePrivate, createPublicKey as nodePublic, generateKeyPairSync, webcrypto } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPrivateKey, createPublicKey } from '../crypto-key-object.js'
import { subtle } from '../webcrypto/index.js'

const MEMBERS = ['n', 'e', 'd', 'p', 'q', 'dp', 'dq', 'qi']
const pad = (value: string): string => Buffer.concat([Buffer.alloc(2), Buffer.from(value, 'base64url')]).toString('base64url')
const padded = (jwk: Record<string, unknown>): Record<string, string> =>
  Object.fromEntries(Object.entries(jwk).map(([name, value]) => [name, MEMBERS.includes(name) ? pad(value as string) : value as string]))

const pair = generateKeyPairSync('rsa', { modulusLength: 2048 })
const jwkOf = (key: unknown): unknown => (key as { export: (options: { format: 'jwk' }) => unknown }).export({ format: 'jwk' })
const exported = { public: pair.publicKey.export({ format: 'jwk' }), private: pair.privateKey.export({ format: 'jwk' }) }
const given = { public: padded(exported.public), private: padded(exported.private) }

afterEach(() => { vi.restoreAllMocks() })

describe('a JWK RSA number with leading zero bytes', () => {
  it('is read by createPublicKey and createPrivateKey as Node reads it', () => {
    expect(jwkOf(createPublicKey({ key: given.public, format: 'jwk' }))).toEqual(nodePublic({ key: given.public, format: 'jwk' }).export({ format: 'jwk' }))
    expect(jwkOf(createPrivateKey({ key: given.private, format: 'jwk' }))).toEqual(nodePrivate({ key: given.private, format: 'jwk' }).export({ format: 'jwk' }))
  })

  it.each(['public', 'private'] as const)('reaches the platform stripped when subtle imports a %s key', async (kind) => {
    const usages = kind === 'public' ? ['verify' as const] : ['sign' as const]
    const algorithm = { name: 'RSA-PSS', hash: 'SHA-256' }
    const real = webcrypto.subtle.importKey.bind(webcrypto.subtle)
    const handed: Array<Record<string, string>> = []
    vi.spyOn(globalThis.crypto.subtle, 'importKey').mockImplementation((async (...args: Parameters<typeof real>) => {
      if ((args[0] as string) === 'jwk') handed.push(args[1] as unknown as Record<string, string>)
      return await real(...args)
    }) as never)
    const input = { ...given[kind] }
    const key = await subtle.importKey('jwk', input, algorithm, true, usages)
    expect(handed).toHaveLength(1)
    for (const name of MEMBERS) if (handed[0]![name] !== undefined) expect(Buffer.from(handed[0]![name]!, 'base64url')[0], name).not.toBe(0)
    expect(input, 'the object the caller gave is left as it was').toEqual(given[kind])
    expect(await subtle.exportKey('jwk', key)).toMatchObject({ n: exported[kind].n, e: exported[kind].e })
  })
})
