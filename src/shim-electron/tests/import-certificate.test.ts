// `app.importCertificate` over real PKCS#12 files, beside Node's own reading of the same bytes: what Node opens imports
// with 0, what it refuses calls back with an error. The fixtures are a throwaway self-signed certificate written by
// OpenSSL, with its default protection (PBES2, AES, a SHA-256 MAC) and with the older one (3DES, a SHA-1 MAC).

import { X509Certificate } from 'node:crypto'
import { createSecureContext } from 'node:tls'
import { describe, expect, it, vi } from 'vitest'
// The real program's answers, recorded by `tests/facts/client-certificate.cjs` (`scripts/record-electron-facts.ts`).
import FACTS from '../../../scripts/data/electron-facts.json' with { type: 'json' }
import { createHttpModule } from '../../shim/http/client.js'
import { HttpsAgent } from '../../shim/http/https-agent.js'
import { kDial } from '../../shim/net/socket.js'
import { connect } from '../../shim/net/tls.js'
import { CHROMIUM_REQUEST, CLIENT_CERTIFICATE, createImportCertificate } from '../client-certificates.js'

const MODERN = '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'
const EMPTY = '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'
const LEGACY = 'MIIJmQIBAzCCCV8GCSqGSIb3DQEHAaCCCVAEgglMMIIJSDCCA/8GCSqGSIb3DQEHBqCCA/AwggPsAgEAMIID5QYJKoZIhvcNAQcBMBwGCiqGSIb3DQEMAQMwDgQIK7knvf5emuMCAggAgIIDuP3odASZP3Cy6bIm5yAZY92JMW1/S8wDaWPVsBdFOETTwGeSmfHUv+8iQtB+SfnWdDL3xobG+7SbchdcRM8LBRPWpeCEPlNvNL8vfyswLCcYs6g87sUGsN+uiKHTwbvVD0yOLDLP7l4YDIL2OXmi0sS7joYEnlLfsA9UXVXjMts2+v/w7YXuYE04RVVEpq3aStAP9CUhtOI2HGTLFUKbaPPs0kVWjgME5PRLHCwANi/I00Kv1/Qljven0npiU4FYhgF9hjaw3zGVnjJBR1MCjz2pmY/6Ywrlyi4yzx4mjKXsdQ0iBXyHgVoKg+9A5cReaNIYI9p7ThyZVX36H67H3NtG1x6oIAy9nOeaPIXqWBX3Apc2gMMJsA+vERkrgN3wwR/LUFklLVpZyDWYkgNPxK/KwletWVx9g/ZIQytE46vJ6+G7fFWFHi8vhoMmqCgt3kgPvSi/gs9bfXj0iVmADaPNwBeh9xcdt6Nat0/rks6PxbcKaLyP71QwtpBeDkaksFH/EgUzAnG2cs27aoxo9GkhUBGuJPfCkcYb0SwkoR9mDgmpBXC+kP4O5UhbkNk8ib+1f3bYQND37RwzBh2vUOCoVBH1/Us90ZjK+G/8tE0aCXlsWq+WEbD9cXYwg33wNJ0IlmAfaF5jY/FdDbV0L5sjITwBo7nIZGSAYkVtIEh96m60JZ/UmS9jQg5yTtQb9f+8AfkWOHuFgim4PbDM2i4eKNqcfSJ8ivP3uBONrCjPyQLIycPV4prPMA9OfaiimWANBZLS6lIxlZWV+S/LRzdtxCj5KD+nJ15uVMJEH1WbTUAbF8Tah1jL5NSRmPPjxHpgG0BHybKf0GL6m9BnMXLc1n/OiHVRT2u6dBXFi7GPas9abswtn9/ecuhVNAZ30QTnc03Vy/rrN1gqie/spF1SBFY66jHNcX31jydmaDB/9kTJ8OOoN9uCWFOPvAIaIv0QFkt39K7sEG8EbpSFlyK9HvpuWwkAWNYUrk2iMkyX5MpMqSx1I+xRxeVHigJQgpjq6eg5VRaPQp4f24ZgUmfq1s+XMuk2no2uknEhZjdHIVX/RvGeyOdHkBtXdwAuTbE2UVvcSwrTSu6EauZmdeoG3lUucqo8//8UzlCTLqNOTIS7grdom85Opv8Y3P2tc8UraB6cRDfCChA16v0TWUDzmHJTLjtBZ5kByqkjbyVcJNnfvsF2qG+L4HF5FpUus0n1cZjDZvJ+DnXfS68CR69hSgzCPGF6yF8VYyJHELehamVDOBAB12owggVBBgkqhkiG9w0BBwGgggUyBIIFLjCCBSowggUmBgsqhkiG9w0BDAoBAqCCBO4wggTqMBwGCiqGSIb3DQEMAQMwDgQIH8sxgStrygoCAggABIIEyHb7uYPeqKcxHvc01ZSVZcN0RvmtL8F5QMToTot0lI3CCRhdW4x1r+8HXGO+DxN7JVmJbl4LiGzqiCznYXtkkybE3xmDCmEJpf2jIUYwJiOv/HsNIl3ZFvUKEjmx0Th7JFeQaOqpIwo2PfyEPpOBlQLEsm/izQRqKvbZzAgMnnhhuE+q7X1Njw/aIzTLkdh5rnadCKYL4FmTzlzcj3mMqHDzHzz7RjUTjTrQiYdI6dfrqALpDJ3x3Ep+75ZBnaHppXA29yRHccsJtlfOOmKRh8fbadbsoreOONjG7Rb7FI1ynjA+h2UZe/QW9MOFSBSmCNP8vqoAz5DoNjx5F3Gj7AR8hA02ABl1bPsrQklIy0TrK1XvBl2dzwZfkIdXdl3Q/u6AK2ADxinwjAPj7Zbnq6vz6NRSxjxV6zMUYa20nrhSJF0cxPmYSU4TVBRXgR7bONzXTfFQwOmb04FcXXB2gkv4xD1TzDkk+/x/TyJlP0uo8GZ+QuhVsCCe112IE9D1PNgtmpM7BmG0UqEQDS2AyF25wknHE0LnJCx7acHCPL0ZRTaCjLKmRBTnD6XwkqctUlWxarVSzB1xQn7c32a5IY4MRJVS2xn2rQDIH8H59u+klef7/5fYqcsS8UrHmr7/KY7ZSAvtSOueXuLe3Nq8rX71JjECUCCen7S5quYv0yaJP4QrzjGT+hJebCWNoWPDtZjJL2zr9/uCGMozGeg3kdV+KJO1MCwLFaJA7MHDT3eHThK1KQQh/eKyX6xmXbNCD4cbGC6F4pc0mhNNjIS8tlCjuPE2x5jpwqdj3HXOCIQsIxU7ItSIusFXAhf7ZAyL6puF7vPAND686u5nPBu4T/EB9CjJ7ZPITl4JFL0cA8VhzkZ2zseVhAJ8xtZ4ob9kMhmeY18HfQC+W7V65rHEfrR6JB0vS3lgxBnYGzbFv93tbHO5VTWP81xaMKT04X2hghDs1mim2NWAB3asIMdo17VnSF6la1HJvloPLZL9ts76qOrNGPPEIfsJg/lHeODz2tAcE0H0+7Mt1xkmbtaaHBfouyINF4j7lFwTHVDq791TwboJffv53SNJBgLomzLXN/2GY7Hx4JMRazog7Y7pGOJh4qmNU9g+yxeOUmc3/Xe7V2bb/QanGO+PHsia9BJxS7XkoWK4Khx0J2UvDtrxaU/nrsngx/fJCEifeJpgtgYR3qLoxHKMErzl/DnaahXih+b2INwIBIcZaV1hp8+IO7rKE7UuO7fnW2uZ2QU7G/3q8sFpwNXtYVgAiPP8vofjwyH6UNuhBJaT+VZ2//rS0tXlMvNLkppZ6xN5ol5c/4qScw3IJEtqrhbRJYxWgC/Rm8XB4NZgZKa230qk0znwNaH+ivI7uJY6tx2YcUZl91H+1Fo/0rApHiF5ekTfe38fp0EKE6myEfku1C6m5mthpjEIiLvVKMZeSdmhsIn6ZDpjjldbZDGaCZKplz4WMgLRWshVkQSZownFneb9DhH7MQDHX2dI6bfCzISqtw7WMw1gteA5HixiUPYeDeiCFKGRkl73DViS4m1JiJkaW33oliEeCbdKA8xwSspHeNVeHOz5X8O3gQ6J8CZbgw75IPolcWtTfU6Nb/5KIOrCOSBNr7hjnXhdAwBBDzElMCMGCSqGSIb3DQEJFTEWBBRfFJBZT3mQlOOXSItyoTmq+8DyKjAxMCEwCQYFKw4DAhoFAAQUSou7mJ0CtFlOTSaWiK5561GBdA8ECIB9Wj6usRoEAgIIAA=='

const bytes = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'base64'))
const FILES: Record<string, Uint8Array> = { modern: bytes(MODERN), empty: bytes(EMPTY), legacy: bytes(LEGACY), junk: new TextEncoder().encode('junk') }

const real = FACTS.facts['client-certificate']

type Choose = (host: string, port: number) => Promise<{ pfx: Uint8Array, passphrase: string } | undefined>

function made (listeners: Array<(...args: any[]) => void> = []) {
  const global: { [CLIENT_CERTIFICATE]?: Choose } = {}
  const importCertificate = createImportCertificate({
    global,
    read: async (path) => { const file = FILES[path]; if (file === undefined) throw new Error('ENOENT'); return file },
    x509: () => X509Certificate,
    app: { listenerCount: () => listeners.length, emit: (_name, ...args) => { for (const each of listeners) each(...args) } }
  })
  const run = async (certificate: unknown, password?: string): Promise<number> =>
    await new Promise((resolve) => { importCertificate({ certificate, password }, resolve) })
  return { global, run }
}

const nodeOpens = (name: string, passphrase: string): boolean => {
  try { createSecureContext({ pfx: Buffer.from(FILES[name]!), passphrase }); return true } catch { return false }
}

describe('app.importCertificate', () => {
  it('imports what Node opens and refuses what Node refuses', async () => {
    const { run } = made()
    for (const [name, password] of [['modern', 'pw'], ['modern', 'no'], ['modern', ''], ['empty', ''], ['empty', 'no'], ['legacy', 'pw'], ['legacy', 'no'], ['junk', 'pw']] as const) {
      const code = await run(name, password)
      // Node's OpenSSL 3 refuses 3DES-era files with no legacy provider only for some ciphers; where it opens one, so does this.
      if (nodeOpens(name, password)) expect(code, `${name} ${password}`).toBe(0)
      else if (name !== 'legacy') expect(code, `${name} ${password}`).toBeLessThan(0)
    }
  })

  it('answers a wrong password, a bad file, a missing one and no path apart', async () => {
    const { run } = made()
    const { codes } = real
    expect([await run('modern', 'no'), await run('junk', 'pw'), await run('nothing', 'pw'), await run(undefined), await run('')])
      .toEqual([codes.wrongPassword, codes.badFile, codes.missingFile, codes.noPath, codes.noPath])
    expect(await run('legacy', 'pw')).toBe(0)
  })

  it('throws for no options, in Electron\'s words', () => {
    const importCertificate = createImportCertificate({ global: {}, read: async () => new Uint8Array(), x509: () => undefined, app: { listenerCount: () => 0, emit: () => {} } })
    let thrown: Error | undefined
    try { importCertificate(undefined) } catch (error) { thrown = error as Error }
    expect([thrown?.constructor.name, thrown?.message]).toEqual(real.codes.noOptions)
  })

  it('offers the first certificate to a connection, with its fields', async () => {
    const seen: unknown[][] = []
    const { global, run } = made([(...args) => { seen.push(args) }])
    expect(global[CLIENT_CERTIFICATE]).toBeUndefined()
    expect(await run('modern', 'pw')).toBe(0)
    const choice = await global[CLIENT_CERTIFICATE]!('example.test', 8443)
    expect(choice).toEqual({ pfx: FILES.modern, passphrase: 'pw' })
    const [event, contents, url, list] = seen[0] as [{ defaultPrevented: boolean }, unknown, string, Array<Record<string, any>>]
    expect([event.defaultPrevented, contents, url.replace(/\d+$/, 'PORT')]).toEqual([false, real.arguments.contents, 'example.test:PORT'])
    expect(url).toBe('example.test:8443')
    expect(Object.keys(list[0]!).sort()).toEqual(real.arguments.entry)
    expect(list[0]!.serialNumber === list[0]!.serialNumber.toUpperCase()).toBe(real.arguments.serialNumberIsUpperCase)
    const node = new X509Certificate(list[0]!.data as string)
    expect(list[0]).toMatchObject({ subjectName: 'probe client', issuerName: 'probe client', subject: { organizations: ['Example Org'], country: 'IT' } })
    expect(list[0]!.serialNumber).toBe(node.serialNumber.toUpperCase())
    expect(list[0]!.fingerprint).toBe(`sha256/${Buffer.from(node.fingerprint256.replaceAll(':', ''), 'hex').toString('base64')}`)
  })

  it('takes what the listener chooses once it prevents the default, and none where it chooses none', async () => {
    const pick = vi.fn((event: { preventDefault: () => void }, _contents: unknown, url: string, list: object[], answer: (chosen?: object) => void) => {
      event.preventDefault()
      queueMicrotask(() => { answer(url.startsWith('a.') ? list[1] : undefined) })
    })
    const { global, run } = made([pick as never])
    await run('modern', 'pw')
    await run('empty', '')
    expect(await global[CLIENT_CERTIFICATE]!('a.test', 443)).toEqual({ pfx: FILES.empty, passphrase: '' })
    expect(await global[CLIENT_CERTIFICATE]!('b.test', 443)).toBeUndefined()
  })

  it('asks once for a server, as the real Electron does, and again after another import', async () => {
    const asked = vi.fn()
    const { global, run } = made([asked])
    await run('modern', 'pw')
    const choose = global[CLIENT_CERTIFICATE]!
    expect(await choose('a.test', 443)).toEqual(await choose('a.test', 443))
    expect(asked.mock.calls.length).toBe(real.askedForTwoRequests)
    await choose('a.test', 444)
    await run('empty', '')
    await choose('a.test', 443)
    expect(asked.mock.calls.length).toBe(3)
  })

  it('takes the first certificate where a listener throws, and leaves the error uncaught', async () => {
    const thrown: Array<() => void> = []
    const timer = vi.spyOn(globalThis, 'queueMicrotask').mockImplementation((run) => { thrown.push(run) })
    try {
      const { global, run } = made([() => { throw new Error('from the listener') }])
      await run('modern', 'pw')
      expect(await global[CLIENT_CERTIFICATE]!('a.test', 443)).toEqual({ pfx: FILES.modern, passphrase: 'pw' })
      expect(thrown).toHaveLength(1)
      expect(thrown[0]).toThrow(real.listenerThatThrows[1]![0] as string)
    } finally {
      timer.mockRestore()
    }
  })
})

describe('the shim\'s tls and an imported certificate', () => {
  it('offers it to the requests Chromium makes in Electron, never to Node\'s own tls and https', async () => {
    expect(real.nodeHttps).toBe('none')
    const holder = globalThis as { [CLIENT_CERTIFICATE]?: Choose }
    holder[CLIENT_CERTIFICATE] = async () => ({ pfx: FILES.modern!, passphrase: 'pw' })
    try {
      const dial = vi.fn(async (_options: unknown): Promise<never> => { throw new Error('stop') })
      const dialled = async (count: number): Promise<unknown> => {
        await vi.waitFor(() => { expect(dial).toHaveBeenCalledTimes(count) })
        return dial.mock.calls[count - 1]![0]
      }
      connect({ host: 'a.test', port: 443, [CHROMIUM_REQUEST]: true, [kDial]: dial } as never).on('error', () => {})
      expect(await dialled(1)).toMatchObject({ host: 'a.test', pfx: FILES.modern, passphrase: 'pw' })
      connect({ host: 'b.test', port: 443, cert: 'C', key: 'K', [CHROMIUM_REQUEST]: true, [kDial]: dial } as never).on('error', () => {})
      expect(await dialled(2)).not.toHaveProperty('pfx')
      connect({ host: 'c.test', port: 443, [kDial]: dial } as never).on('error', () => {})
      expect(await dialled(3)).not.toHaveProperty('pfx')

      // Through `https`, whose agent keeps a connection made with it apart from one made without.
      const https = createHttpModule({ connect: dial as never, defaultPort: 443, protocol: 'https:' })
      https.request({ host: 'd.test', [CHROMIUM_REQUEST]: true } as never).on('error', () => {}).end()
      expect(await dialled(4)).toMatchObject({ pfx: FILES.modern })
      https.request({ host: 'd.test' }).on('error', () => {}).end()
      expect(await dialled(5)).not.toHaveProperty('pfx')
      const names = [{ host: 'd.test' }, { host: 'd.test', [CHROMIUM_REQUEST]: true }].map((options) => new HttpsAgent().getName(options as never))
      expect(new Set(names).size).toBe(2)
    } finally {
      delete holder[CLIENT_CERTIFICATE]
    }
  })
})
