import { describe, expect, it } from 'vitest'
import { createSafeStorage, openSafeStorage, OPEN_KEY, type SafeStorageNode } from '../safe-storage.js'
import { RUNTIME_GLOBAL, type BootEnv } from '../seams.js'
import crypto from '../../shim/polyfills/crypto.js'
import facts from '../../../scripts/data/electron-facts.json'
import { ElectronShimError } from '../errors.js'
import type { Orivon } from '../../contracts/capability-api.js'

/** A page with no Node layer. */
const NONE = { node: () => undefined, folder: () => '/s', warn: () => {} }

/** The realm's Node layer: the page's `crypto`, and a folder in memory. */
function node (files = new Map<string, string>()): { layer: SafeStorageNode, files: Map<string, string> } {
  const layer: SafeStorageNode = {
    crypto: crypto as unknown as SafeStorageNode['crypto'],
    fs: {
      mkdir: async () => {},
      readFile: async (path) => {
        const text = files.get(path)
        if (text === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
        return text
      },
      writeFile: async (path, data, options) => {
        if (options?.flag === 'wx' && files.has(path)) throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' })
        files.set(path, data)
      }
    }
  }
  return { layer, files }
}

/** `orivon.secrets` as a reversible stand-in: a sealed value is the bytes under a marker. */
const sealing = (available = true): Pick<Orivon, 'secrets'> => fakeSecrets({
  available: async () => available,
  encrypt: async (plain) => new Uint8Array([0x7a, ...plain]),
  decrypt: async (sealed) => {
    if (sealed[0] !== 0x7a) throw Object.assign(new Error('invalid'), { code: 'invalid' })
    return sealed.slice(1)
  }
})

async function opened (files = new Map<string, string>(), orivon = sealing(), warnings: string[] = []) {
  const { layer } = node(files)
  const storage = createSafeStorage(orivon, { node: () => layer, folder: () => '/s/', warn: (message) => { warnings.push(message) } })
  await (storage as unknown as { [OPEN_KEY]: () => Promise<void> })[OPEN_KEY]()
  return { storage, files, warnings }
}

function fakeSecrets (overrides: Partial<Orivon['secrets']> = {}): Pick<Orivon, 'secrets'> {
  return {
    secrets: {
      available: async () => true,
      encrypt: async () => new Uint8Array([1, 2, 3]),
      decrypt: async () => new TextEncoder().encode('decrypted'),
      ...overrides
    }
  }
}

describe('createSafeStorage -- the async trio (ADR-0033)', () => {
  it('isAsyncEncryptionAvailable mirrors orivon.secrets.available()', async () => {
    const trueOrivon = fakeSecrets({ available: async () => true })
    expect(await createSafeStorage(trueOrivon, NONE).isAsyncEncryptionAvailable()).toBe(true)

    const falseOrivon = fakeSecrets({ available: async () => false })
    expect(await createSafeStorage(falseOrivon, NONE).isAsyncEncryptionAvailable()).toBe(false)
  })

  it('encryptStringAsync UTF-8 encodes the string and hands it to orivon.secrets.encrypt, returning a Buffer', async () => {
    let seen: Uint8Array | undefined
    const orivon = fakeSecrets({ encrypt: async (plaintext) => { seen = plaintext; return new Uint8Array([9]) } })
    const result = await createSafeStorage(orivon, NONE).encryptStringAsync('a secret 🔑')
    expect(seen).toEqual(new TextEncoder().encode('a secret 🔑'))
    expect(Buffer.isBuffer(result)).toBe(true)
    expect([...result]).toEqual([9])
  })

  it('decryptStringAsync UTF-8 decodes what orivon.secrets.decrypt returns, with shouldReEncrypt always false', async () => {
    const orivon = fakeSecrets({ decrypt: async () => new TextEncoder().encode('a secret 🔑') })
    const result = await createSafeStorage(orivon, NONE).decryptStringAsync(Buffer.from([1]))
    expect(result).toEqual({ shouldReEncrypt: false, result: 'a secret 🔑' })
  })

  it('decryptStringAsync refuses (not-built) rather than return mangled text for bytes that are not valid UTF-8', async () => {
    const orivon = fakeSecrets({ decrypt: async () => new Uint8Array([0xff, 0xfe, 0xfd]) })
    await expect(createSafeStorage(orivon, NONE).decryptStringAsync(Buffer.from([1]))).rejects.toThrow(ElectronShimError)
  })
})

describe('safeStorage, synchronous, once the boot has opened the key', () => {
  const measured = facts.facts.system.basic

  it('with no key answers as Electron on Linux with no keyring: unavailable, and its own messages', () => {
    const storage = createSafeStorage(sealing(), NONE)
    expect([storage.isEncryptionAvailable(), storage.getSelectedStorageBackend()]).toEqual([false, 'unknown'])
    expect(() => storage.encryptString('x')).toThrow(facts.facts.system.storage.plain.threw)
    expect(() => storage.decryptString(Buffer.from('v10'))).toThrow(facts.facts.system.storage.notEncrypted.threw)
  })

  it('after setUsePlainTextEncryption(true) writes the very bytes Electron writes under its fixed key', async () => {
    const { layer } = node()
    const storage = createSafeStorage(sealing(false), { node: () => layer, folder: () => '/s', warn: () => {} })
    storage.setUsePlainTextEncryption(true)
    expect([storage.isEncryptionAvailable(), storage.getSelectedStorageBackend()]).toEqual([measured.after, measured.backend])
    expect(storage.encryptString('a secret \u00e9').toString('base64')).toBe(measured.text.value)
    expect(storage.encryptString('').toString('base64')).toBe(measured.empty.value)
    expect(storage.decryptString(Buffer.from(measured.text.value, 'base64'))).toBe(measured.back.value)
    expect(() => storage.decryptString(Buffer.from('plain'))).toThrow(measured.notEncrypted.threw)
    expect(() => storage.decryptString('v10' as never)).toThrow(measured.notBuffer.threw)
    await expect(storage.decryptStringAsync(Buffer.from(measured.text.value, 'base64'))).resolves.toEqual({ shouldReEncrypt: false, result: measured.back.value })
  })

  it('keeps a sealed key in Local State, and the next start reads what the first wrote', async () => {
    const first = await opened()
    expect([first.storage.isEncryptionAvailable(), first.storage.getSelectedStorageBackend()]).toEqual([true, 'gnome_libsecret'])
    const written = first.storage.encryptString('token')
    expect(written.subarray(0, 3).toString()).toBe('v11')
    expect([...first.files.keys()]).toEqual(['/s/Local State'])
    const second = await opened(first.files)
    expect(second.storage.decryptString(written)).toBe('token')
    // The asynchronous calls read and write the same format, and still read what `orivon.secrets` sealed.
    await expect(second.storage.decryptStringAsync(written)).resolves.toMatchObject({ result: 'token' })
    expect(second.storage.decryptString(await second.storage.encryptStringAsync('later'))).toBe('later')
    await expect(second.storage.decryptStringAsync(Buffer.from([0x7a, 0x68, 0x69]))).resolves.toMatchObject({ result: 'hi' })
    const tampered = Buffer.from(written)
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 1
    expect(() => second.storage.decryptString(tampered)).toThrow('Error while decrypting')
  })

  it('never replaces a key file it cannot open', async () => {
    for (const held of ['not json', JSON.stringify({ os_crypt: { encrypted_key: Buffer.from('other').toString('base64') } })]) {
      const files = new Map([['/s/Local State', held]])
      const { storage, warnings } = await opened(files)
      expect([storage.isEncryptionAvailable(), files.get('/s/Local State'), warnings.length]).toEqual([false, held, 1])
    }
  })

  it('keeps what else Local State holds', async () => {
    const { files } = await opened(new Map([['/s/Local State', '{"browser":{"a":1}}']]))
    expect(JSON.parse(files.get('/s/Local State') ?? '')).toMatchObject({ browser: { a: 1 }, os_crypt: {} })
  })

  it('the boot\'s step asks the realm\'s safeStorage to open its key', async () => {
    let calls = 0
    const electron = { safeStorage: { [OPEN_KEY]: async () => { calls++ } } }
    await openSafeStorage({ global: { [RUNTIME_GLOBAL]: { runtime: { require: () => electron } } } } as unknown as BootEnv)
    expect(calls).toBe(1)
  })

  it('writes nothing for a site that holds no secrets grant', async () => {
    const { storage, files } = await opened(new Map(), sealing(false))
    expect([storage.isEncryptionAvailable(), files.size]).toEqual([false, 0])
  })
})

describe('createSafeStorage -- the names it has and lacks (A169)', () => {
  it('a name Electron does not have is undefined, as on Electron\'s', () => {
    expect((createSafeStorage(fakeSecrets(), NONE) as unknown as Record<string, unknown>).somethingNotRealEither).toBeUndefined()
  })

  it.each(['getSelectedStorageBackend', 'setUsePlainTextEncryption'])('safeStorage.%s is there, as on Linux', (method) => {
    const storage = createSafeStorage(fakeSecrets(), NONE) as unknown as Record<string, unknown>
    expect(typeof storage[method]).toBe('function')
  })
})

describe('the key file', () => {
  /** The web's locks, as far as one name of them goes. */
  const locks = () => {
    let tail: Promise<unknown> = Promise.resolve()
    return { request: async (_name: string, run: () => Promise<void>) => { const next = tail.then(run); tail = next.catch(() => {}); await next } }
  }

  it('that is empty holds no key, so one is made', async () => {
    const { storage, files } = await opened(new Map([['/s/Local State', '']]))
    expect(storage.isEncryptionAvailable()).toBe(true)
    expect(JSON.parse(files.get('/s/Local State') as string)).toHaveProperty('os_crypt.encrypted_key')
  })

  it('is made by one tab at a time, so two of them hold the same key', async () => {
    const files = new Map([['/s/Local State', '']])
    const held = locks()
    const tabs = [node(files), node(files)].map(({ layer }) => createSafeStorage(sealing(), { node: () => layer, folder: () => '/s', warn: () => {}, locks: () => held }))
    await Promise.all(tabs.map(async (tab) => { await (tab as unknown as { [OPEN_KEY]: () => Promise<void> })[OPEN_KEY]() }))
    expect(tabs[1]?.decryptString(tabs[0]?.encryptString('word') as Buffer)).toBe('word')
  })
})
