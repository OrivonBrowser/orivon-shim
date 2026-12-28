// safeStorage over a key of the site's own. Electron reaches the OS keyring at once; a page reaches `orivon.secrets` only
// by waiting, so the boot opens the key while the page is held (`openSafeStorage`), and the synchronous calls then work
// in the page. The data key is 32 random bytes kept in `<sessionData>/Local State`, sealed by `orivon.secrets`; a sealed
// key that cannot be opened is never replaced, which would lose everything written with it. What the synchronous calls
// write is `v11`, a 12-byte nonce and AES-256-GCM; with no key and after `setUsePlainTextEncryption(true)` they write
// what Electron on Linux writes with no keyring: `v10` and AES-128-CBC under a fixed key, byte for byte. The
// asynchronous calls read both, and what `orivon.secrets` sealed directly.

import { refuse } from './errors.js'
import { REFUSED_MEMBERS } from './generated/refused-members.js'
import { notConsidered, refusingProxy } from './unimplemented.js'
import { RUNTIME_GLOBAL, type BootStep } from './seams.js'
import type { Orivon } from '../contracts/capability-api.js'

export interface DecryptStringAsyncReturnValue {
  readonly shouldReEncrypt: boolean
  readonly result: string
}

export interface ElectronSafeStorage {
  isEncryptionAvailable(): boolean
  encryptString(plainText: string): Buffer
  decryptString(encrypted: Buffer): string
  getSelectedStorageBackend(): 'basic_text' | 'gnome_libsecret' | 'unknown'
  setUsePlainTextEncryption(usePlainText: boolean): void
  isAsyncEncryptionAvailable(): Promise<boolean>
  encryptStringAsync(plainText: string): Promise<Buffer>
  decryptStringAsync(encrypted: Buffer): Promise<DecryptStringAsyncReturnValue>
}

/** What the boot calls on `electron.safeStorage` to open the key; no name an app reads or writes. */
export const OPEN_KEY = Symbol.for('orivon.shim.safeStorage.openKey')

type Cipher = { update: (data: Uint8Array) => Uint8Array, final: () => Uint8Array, getAuthTag?: () => Uint8Array, setAuthTag?: (tag: Uint8Array) => void }

/** The realm's Node layer: its `crypto` does the ciphers, and its `fs` keeps the sealed key. */
export interface SafeStorageNode {
  readonly crypto: {
    readonly createCipheriv: (name: string, key: Uint8Array, iv: Uint8Array) => Cipher
    readonly createDecipheriv: (name: string, key: Uint8Array, iv: Uint8Array) => Cipher
    readonly pbkdf2Sync: (password: string, salt: string, iterations: number, length: number, digest: string) => Uint8Array
    readonly randomBytes: (length: number) => Uint8Array
  }
  readonly fs: {
    mkdir: (path: string, options: { recursive: true }) => Promise<unknown>
    readFile: (path: string, encoding: 'utf8') => Promise<string>
    writeFile: (path: string, data: string, options?: { flag: 'wx' }) => Promise<void>
  }
}

export interface KeyLocks { request: (name: string, run: () => Promise<void>) => Promise<unknown> }

/** The web lock of the site under which the key file is read and made. */
const KEY_LOCK = 'orivon-electron-safe-storage'

export interface SafeStorageDeps {
  /** The page's web locks; with none there is no other tab to wait for. */
  readonly locks?: () => KeyLocks | null | undefined
  /** Read at each use; `undefined` in a page with no Node layer, where only the asynchronous calls work. */
  readonly node: () => SafeStorageNode | undefined
  /** `app.getPath('sessionData')`, where the sealed key is kept. */
  readonly folder: () => string
  readonly warn: (message: string, error?: unknown) => void
}

// Made at each use: a realm that loads this module need not have either yet.
const utf8 = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text) as Uint8Array<ArrayBuffer>
const fromUtf8 = (bytes: Uint8Array): string => new TextDecoder('utf-8', { fatal: true }).decode(bytes)

const KEY_FILE = 'Local State'
const GCM = 'aes-256-gcm'
const CBC = 'aes-128-cbc'
const NONCE = 12
const TAG = 16
const PREFIX = 3

// Electron's own messages.
const UNAVAILABLE_ENCRYPT = 'Error while encrypting the text provided to safeStorage.encryptString. Encryption is not available.'
const UNAVAILABLE_DECRYPT = 'Error while decrypting the ciphertext provided to safeStorage.decryptString. Decryption is not available.'
const NOT_ENCRYPTED = 'Error while decrypting the ciphertext provided to safeStorage.decryptString. Ciphertext does not appear to be encrypted.'
const DECRYPT_FAILED = 'Error while decrypting the ciphertext provided to safeStorage.decryptString.'

const prefixOf = (bytes: Uint8Array): string => String.fromCharCode(...bytes.subarray(0, PREFIX))

const join = (...parts: Uint8Array[]): Buffer => {
  const all = new Uint8Array(parts.reduce((length, part) => length + part.length, 0))
  let at = 0
  for (const part of parts) { all.set(part, at); at += part.length }
  return Buffer.from(all.buffer, 0, all.length)
}

export function createSafeStorage (orivon: Pick<Orivon, 'secrets'>, deps: SafeStorageDeps): ElectronSafeStorage {
  let key: Uint8Array | undefined
  let plainText = false
  let opening: Promise<void> | undefined

  /** One tab of the site at a time, so none reads a key file another is still writing. */
  const alone = async (run: () => Promise<void>): Promise<void> => {
    const locks = deps.locks?.()
    if (locks === undefined || locks === null) await run()
    else await locks.request(KEY_LOCK, run)
  }

  const open = async (): Promise<void> => {
    const node = deps.node()
    if (node === undefined || await orivon.secrets?.available() !== true) return
    const folder = deps.folder().replace(/\/+$/, '')
    const file = `${folder}/${KEY_FILE}`
    const read = async (): Promise<string | undefined> => {
      try { return await node.fs.readFile(file, 'utf8') } catch (error) {
        if ((error as { code?: string }).code === 'ENOENT') return undefined
        throw error
      }
    }
    /** The key the file holds, or `undefined` where it holds none. A file that is not JSON, or a key that does not open, throws. */
    const unseal = async (text: string): Promise<{ state: Record<string, unknown>, key: Uint8Array | undefined }> => {
      const state = JSON.parse(text) as { os_crypt?: { encrypted_key?: unknown } } & Record<string, unknown>
      const sealed = state.os_crypt?.encrypted_key
      if (typeof sealed !== 'string') return { state, key: undefined }
      const opened = await orivon.secrets.decrypt(new Uint8Array(Buffer.from(sealed, 'base64')))
      if (opened.length !== 32) throw new Error(`${file} holds a key of ${String(opened.length)} bytes, not 32`)
      return { state, key: opened }
    }

    const found = await read()
    // An empty file is one a tab began to make and did not fill: it holds no key to keep.
    const text = found === '' ? undefined : found
    const held = text === undefined ? undefined : await unseal(text)
    if (held?.key !== undefined) { key = held.key; return }
    const made = node.crypto.randomBytes(32)
    const sealed = await orivon.secrets.encrypt(new Uint8Array(made))
    const state = JSON.stringify({ ...held?.state, os_crypt: { encrypted_key: Buffer.from(sealed).toString('base64') } })
    await node.fs.mkdir(folder, { recursive: true })
    try {
      await node.fs.writeFile(file, state, found === undefined ? { flag: 'wx' } : undefined)
      key = made
    } catch (error) {
      // Another tab of the site wrote its key first: that one is the site's.
      if ((error as { code?: string }).code !== 'EEXIST') throw error
      key = (await unseal(await node.fs.readFile(file, 'utf8'))).key
    }
  }

  const openKey = async (): Promise<void> => {
    opening ??= alone(open).catch((error: unknown) => {
      deps.warn('safeStorage: the key could not be opened, so isEncryptionAvailable() answers false. The key file is left as it is.', error)
    })
    await opening
  }

  const available = (): boolean => (key !== undefined || plainText) && deps.node() !== undefined

  const run = (cipher: Cipher, data: Uint8Array): Uint8Array => join(cipher.update(data), cipher.final())

  const fixed = (crypto: SafeStorageNode['crypto']): { key: Uint8Array, iv: Uint8Array } =>
    ({ key: crypto.pbkdf2Sync('peanuts', 'saltysalt', 1, 16, 'sha1'), iv: new Uint8Array(16).fill(0x20) })

  const encrypt = (text: string): Buffer => {
    const node = deps.node()
    if (!available() || node === undefined) throw new Error(UNAVAILABLE_ENCRYPT)
    if (typeof text !== 'string') throw new TypeError('Error processing argument at index 0, conversion failure from ' + String(text))
    if (text === '') return Buffer.alloc(0)
    const bytes = utf8(text)
    if (key === undefined) {
      const own = fixed(node.crypto)
      return join(utf8('v10'), run(node.crypto.createCipheriv(CBC, own.key, own.iv), bytes))
    }
    const nonce = node.crypto.randomBytes(NONCE)
    const cipher = node.crypto.createCipheriv(GCM, key, nonce)
    const sealed = run(cipher, bytes)
    return join(utf8('v11'), nonce, sealed, cipher.getAuthTag?.() as Uint8Array)
  }

  const decrypt = (encrypted: Uint8Array): string => {
    const node = deps.node()
    if (!available() || node === undefined) throw new Error(UNAVAILABLE_DECRYPT)
    if (!(encrypted instanceof Uint8Array) && !ArrayBuffer.isView(encrypted)) throw new TypeError('Expected the first argument of decryptString() to be a buffer')
    const bytes = new Uint8Array(encrypted.buffer, encrypted.byteOffset, encrypted.byteLength)
    if (bytes.length === 0) return ''
    const prefix = prefixOf(bytes)
    if (prefix !== 'v10' && prefix !== 'v11') throw new Error(NOT_ENCRYPTED)
    try {
      if (prefix === 'v10') {
        const own = fixed(node.crypto)
        return Buffer.from(run(node.crypto.createDecipheriv(CBC, own.key, own.iv), bytes.subarray(PREFIX))).toString('utf8')
      }
      if (key === undefined) throw new Error('no key')
      const cipher = node.crypto.createDecipheriv(GCM, key, bytes.subarray(PREFIX, PREFIX + NONCE))
      cipher.setAuthTag?.(bytes.subarray(bytes.length - TAG))
      return Buffer.from(run(cipher, bytes.subarray(PREFIX + NONCE, bytes.length - TAG))).toString('utf8')
    } catch (error) {
      throw new Error(DECRYPT_FAILED, { cause: error })
    }
  }

  const known: ElectronSafeStorage & { [OPEN_KEY]: () => Promise<void> } = {
    [OPEN_KEY]: openKey,
    isEncryptionAvailable: available,
    encryptString: encrypt,
    decryptString: decrypt,
    getSelectedStorageBackend: () => key !== undefined ? 'gnome_libsecret' : plainText ? 'basic_text' : 'unknown',
    // Electron takes it only where no keyring was found.
    setUsePlainTextEncryption: (usePlainText) => { plainText = usePlainText === true && key === undefined },
    async isAsyncEncryptionAvailable () {
      return key !== undefined || await orivon.secrets.available()
    },
    async encryptStringAsync (text) {
      if (key !== undefined || (plainText && !await orivon.secrets.available())) return encrypt(text)
      return Buffer.from(await orivon.secrets.encrypt(utf8(text)))
    },
    async decryptStringAsync (encrypted) {
      const prefix = prefixOf(encrypted)
      if (deps.node() !== undefined && ((prefix === 'v10') || (prefix === 'v11' && key !== undefined))) {
        const opened = key === undefined && !plainText
        // A `v10` value is read with the fixed key whatever else is available, as Electron reads one.
        if (opened) plainText = true
        try { return { shouldReEncrypt: false, result: decrypt(encrypted) } } finally { if (opened) plainText = false }
      }
      const plaintext = await orivon.secrets.decrypt(new Uint8Array(encrypted))
      let result: string
      try {
        result = fromUtf8(plaintext)
      } catch {
        throw refuse('safeStorage.decryptStringAsync', 'not-built',
          'the decrypted bytes are not valid UTF-8 text -- safeStorage.decryptString(Async) is ' +
          'string-only; a ciphertext that started as arbitrary bytes was never encrypted through ' +
          'this method to begin with.')
      }
      // orivon.secrets has no key rotation: the same key is derived at every call, so nothing asks to re-encrypt.
      return { shouldReEncrypt: false, result }
    }
  }
  return refusingProxy(known, (prop) => notConsidered(`safeStorage.${prop}`), REFUSED_MEMBERS.safeStorage ?? [])
}

/**
 * The boot's step, before main runs: opens the key, so the synchronous calls answer from main's first line.
 * `orivon.secrets.available()` is `false` for a site with no `secrets` grant, and nothing is opened or written then.
 */
export const openSafeStorage: BootStep = async (env) => {
  await openKeyOf(env.global[RUNTIME_GLOBAL]?.runtime?.require('electron'))
}

/** Opens the key of the `safeStorage` of `electron`, where it has one. */
export async function openKeyOf (electron: unknown): Promise<void> {
  await (electron as { safeStorage?: { [OPEN_KEY]?: () => Promise<void> } } | undefined)?.safeStorage?.[OPEN_KEY]?.()
}
