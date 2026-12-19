// `crypto.getCipherInfo(nameOrNid[, options])` for the ciphers the page's `createCipheriv` takes: Node's answer for
// each (OpenSSL's name, number, mode and sizes), read from Node itself, and `undefined` for any other name or number,
// where Node answers for the ~130 ciphers OpenSSL has. Node's argument checks and the `keyLength` and `ivLength` options
// are Node's own.

import { invalidArgType, invalidOption, outOfRangeError } from '../arg-errors.js'

type Mode = 'ecb' | 'cbc' | 'cfb' | 'ofb' | 'ctr' | 'gcm'

interface CipherRow {
  /** OpenSSL's own name for the cipher, which is not always the one asked for (`aes-128-gcm` is `id-aes128-gcm`). */
  readonly name: string
  readonly nid: number
  readonly mode: Mode
  readonly blockSize: number
  /** 0 for a mode with no initialisation vector. */
  readonly ivLength: number
  readonly keyLength: number
  /** Single DES, which OpenSSL 3 keeps in its legacy provider: Node answers for it by name, and gives no answer once an option asks it to be set up. */
  readonly legacy: boolean
}

/** Every name `createCipheriv` takes, with what `crypto.getCipherInfo` of Node 24 answers for it: name asked for, then the answer's fields. */
const TABLE: ReadonlyArray<readonly [string, string, number, Mode, number, number, number]> = [
  ['des-ecb', 'des-ecb', 29, 'ecb', 8, 0, 8],
  ['des', 'des-cbc', 31, 'cbc', 8, 8, 8],
  ['des-cbc', 'des-cbc', 31, 'cbc', 8, 8, 8],
  ['des3', 'des-ede3-cbc', 44, 'cbc', 8, 8, 24],
  ['des-ede3-cbc', 'des-ede3-cbc', 44, 'cbc', 8, 8, 24],
  ['des-ede3', 'des-ede3', 33, 'ecb', 8, 0, 24],
  ['des-ede-cbc', 'des-ede-cbc', 43, 'cbc', 8, 8, 16],
  ['des-ede', 'des-ede', 32, 'ecb', 8, 0, 16],
  ['aes-128-ecb', 'aes-128-ecb', 418, 'ecb', 16, 0, 16],
  ['aes-192-ecb', 'aes-192-ecb', 422, 'ecb', 16, 0, 24],
  ['aes-256-ecb', 'aes-256-ecb', 426, 'ecb', 16, 0, 32],
  ['aes-128-cbc', 'aes-128-cbc', 419, 'cbc', 16, 16, 16],
  ['aes-192-cbc', 'aes-192-cbc', 423, 'cbc', 16, 16, 24],
  ['aes-256-cbc', 'aes-256-cbc', 427, 'cbc', 16, 16, 32],
  ['aes128', 'aes-128-cbc', 419, 'cbc', 16, 16, 16],
  ['aes192', 'aes-192-cbc', 423, 'cbc', 16, 16, 24],
  ['aes256', 'aes-256-cbc', 427, 'cbc', 16, 16, 32],
  ['aes-128-cfb', 'aes-128-cfb', 421, 'cfb', 1, 16, 16],
  ['aes-192-cfb', 'aes-192-cfb', 425, 'cfb', 1, 16, 24],
  ['aes-256-cfb', 'aes-256-cfb', 429, 'cfb', 1, 16, 32],
  ['aes-128-cfb8', 'aes-128-cfb8', 653, 'cfb', 1, 16, 16],
  ['aes-192-cfb8', 'aes-192-cfb8', 654, 'cfb', 1, 16, 24],
  ['aes-256-cfb8', 'aes-256-cfb8', 655, 'cfb', 1, 16, 32],
  ['aes-128-cfb1', 'aes-128-cfb1', 650, 'cfb', 1, 16, 16],
  ['aes-192-cfb1', 'aes-192-cfb1', 651, 'cfb', 1, 16, 24],
  ['aes-256-cfb1', 'aes-256-cfb1', 652, 'cfb', 1, 16, 32],
  ['aes-128-ofb', 'aes-128-ofb', 420, 'ofb', 1, 16, 16],
  ['aes-192-ofb', 'aes-192-ofb', 424, 'ofb', 1, 16, 24],
  ['aes-256-ofb', 'aes-256-ofb', 428, 'ofb', 1, 16, 32],
  ['aes-128-ctr', 'aes-128-ctr', 904, 'ctr', 1, 16, 16],
  ['aes-192-ctr', 'aes-192-ctr', 905, 'ctr', 1, 16, 24],
  ['aes-256-ctr', 'aes-256-ctr', 906, 'ctr', 1, 16, 32],
  ['aes-128-gcm', 'id-aes128-gcm', 895, 'gcm', 1, 12, 16],
  ['aes-192-gcm', 'id-aes192-gcm', 898, 'gcm', 1, 12, 24],
  ['aes-256-gcm', 'id-aes256-gcm', 901, 'gcm', 1, 12, 32]
]

const byName = new Map<string, CipherRow>()
const byNid = new Map<number, CipherRow>()
for (const [asked, name, nid, mode, blockSize, ivLength, keyLength] of TABLE) {
  const row: CipherRow = { name, nid, mode, blockSize, ivLength, keyLength, legacy: name === 'des-ecb' || name === 'des-cbc' }
  byName.set(asked, row)
  byNid.set(nid, row)
}

const INT32_MIN = -(2 ** 31)
const INT32_MAX = 2 ** 31 - 1

/** Node's `validateInt32` for a property of `options`. */
function checkedInt32 (value: unknown, property: 'keyLength' | 'ivLength'): number {
  if (typeof value !== 'number') throw invalidOption(property, 'of type number', value)
  if (!Number.isInteger(value)) throw outOfRangeError(`options.${property}`, 'an integer', value)
  if (value < INT32_MIN || value > INT32_MAX) throw outOfRangeError(`options.${property}`, `>= ${String(INT32_MIN)} && <= ${String(INT32_MAX)}`, value)
  return value
}

export interface CipherInfo {
  mode: string
  name: string
  nid: number
  blockSize?: number
  ivLength?: number
  keyLength: number
}

export function getCipherInfo (nameOrNid: string | number, options?: { keyLength?: number, ivLength?: number }): CipherInfo | undefined {
  if (typeof nameOrNid !== 'string' && typeof nameOrNid !== 'number') throw invalidArgType('nameOrNid', 'one of type string or number', nameOrNid)
  if (typeof nameOrNid === 'number') {
    if (!Number.isInteger(nameOrNid)) throw outOfRangeError('nameOrNid', 'an integer', nameOrNid)
    if (nameOrNid < INT32_MIN || nameOrNid > INT32_MAX) throw outOfRangeError('nameOrNid', `>= ${String(INT32_MIN)} && <= ${String(INT32_MAX)}`, nameOrNid)
  }
  let keyLength: number | undefined
  let ivLength: number | undefined
  if (options !== undefined) {
    if (typeof options !== 'object' || options === null || Array.isArray(options)) throw invalidArgType('options', 'of type object', options)
    if (options.keyLength !== undefined) keyLength = checkedInt32(options.keyLength, 'keyLength')
    if (options.ivLength !== undefined) ivLength = checkedInt32(options.ivLength, 'ivLength')
  }
  const row = typeof nameOrNid === 'string' ? byName.get(nameOrNid.toLowerCase()) : byNid.get(nameOrNid)
  if (row === undefined) return undefined
  if (row.legacy && (keyLength !== undefined || ivLength !== undefined)) return undefined
  if (keyLength !== undefined && keyLength !== row.keyLength) return undefined
  // GCM takes an initialisation vector of any length; every other mode has the one length its row says (none for ECB).
  const iv = row.mode === 'gcm' && ivLength !== undefined ? ivLength : row.ivLength
  if (ivLength !== undefined && row.mode !== 'gcm' && ivLength !== row.ivLength) return undefined
  // Key order as Node's: mode, name, nid, blockSize, ivLength, keyLength; a vector of length 0 is left out.
  return { mode: row.mode, name: row.name, nid: row.nid, blockSize: row.blockSize, ...(iv !== 0 ? { ivLength: iv } : {}), keyLength: row.keyLength }
}
