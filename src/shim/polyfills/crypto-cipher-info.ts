// `crypto.getCipherInfo(nameOrNid[, options])`: Node's answer for every cipher its OpenSSL knows (name, number, mode and
// sizes, read from Node itself), with Node's argument checks and `keyLength` and `ivLength` options. The same table says
// what `createCipheriv` needs to know of a cipher (crypto-ciphers.ts).

import { invalidArgType, invalidOption, outOfRangeError } from '../arg-errors.js'

export type CipherMode = 'ecb' | 'cbc' | 'cfb' | 'ofb' | 'ctr' | 'gcm' | 'ccm' | 'ocb' | 'wrap' | 'xts' | 'stream'

export interface CipherRow {
  /** OpenSSL's own name for the cipher, which is not always the one asked for (`aes-128-gcm` is `id-aes128-gcm`). */
  readonly name: string
  readonly nid: number
  readonly mode: CipherMode
  /** 0 for a stream cipher, which has no block size. */
  readonly blockSize: number
  /** 0 for a mode with no initialisation vector. */
  readonly ivLength: number
  readonly keyLength: number
  /** In OpenSSL 3's legacy provider, which Node does not load: named and described, and refused when it is set up. */
  readonly legacy: boolean
}

/**
 * Every cipher Node 24.11.1 knows by name or number, read from Node itself: `name nid mode blockSize ivLength keyLength
 * served|legacy` and then the other names and object identifiers it answers to.
 */
const TABLE: readonly string[] = [
  'rc4 5 stream 0 0 16 legacy 1.2.840.113549.3.4',
  'des-ecb 29 ecb 8 0 8 legacy 1.3.14.3.2.6',
  'des-cfb 30 cfb 1 8 8 legacy 1.3.14.3.2.9',
  'des-cbc 31 cbc 8 8 8 legacy des 1.3.14.3.2.7',
  'des-ede 32 ecb 8 0 16 served des-ede-ecb 1.3.14.3.2.17',
  'des-ede3 33 ecb 8 0 24 served des-ede3-ecb',
  'idea-cbc 34 cbc 8 8 16 legacy idea 1.3.6.1.4.1.188.7.1.1.2',
  'idea-cfb 35 cfb 1 8 16 legacy',
  'idea-ecb 36 ecb 8 0 16 legacy',
  'rc2-cbc 37 cbc 8 8 16 legacy rc2 rc2-128 1.2.840.113549.3.2',
  'rc2-ecb 38 ecb 8 0 16 legacy',
  'rc2-cfb 39 cfb 1 8 16 legacy',
  'rc2-ofb 40 ofb 1 8 16 legacy',
  'des-ede-cbc 43 cbc 8 8 16 served',
  'des-ede3-cbc 44 cbc 8 8 24 served des3 1.2.840.113549.3.7',
  'des-ofb 45 ofb 1 8 8 legacy 1.3.14.3.2.8',
  'idea-ofb 46 ofb 1 8 16 legacy',
  'des-ede-cfb 60 cfb 1 8 16 served',
  'des-ede3-cfb 61 cfb 1 8 24 served',
  'des-ede-ofb 62 ofb 1 8 16 served',
  'des-ede3-ofb 63 ofb 1 8 24 served',
  'desx-cbc 80 cbc 8 8 24 legacy desx',
  'bf-cbc 91 cbc 8 8 16 legacy bf blowfish 1.3.6.1.4.1.3029.1.2',
  'bf-ecb 92 ecb 8 0 16 legacy',
  'bf-cfb 93 cfb 1 8 16 legacy',
  'bf-ofb 94 ofb 1 8 16 legacy',
  'rc4-40 97 stream 0 0 5 legacy',
  'rc2-40-cbc 98 cbc 8 8 5 legacy rc2-40',
  'cast5-cbc 108 cbc 8 8 16 legacy cast-cbc cast 1.2.840.113533.7.66.10',
  'cast5-ecb 109 ecb 8 0 16 legacy',
  'cast5-cfb 110 cfb 1 8 16 legacy',
  'cast5-ofb 111 ofb 1 8 16 legacy',
  'rc2-64-cbc 166 cbc 8 8 8 legacy rc2-64',
  'id-smime-alg-cms3deswrap 246 wrap 8 0 24 served des3-wrap 1.2.840.113549.1.9.16.3.6',
  'aes-128-ecb 418 ecb 16 0 16 served 2.16.840.1.101.3.4.1.1',
  'aes-128-cbc 419 cbc 16 16 16 served aes128 2.16.840.1.101.3.4.1.2',
  'aes-128-ofb 420 ofb 1 16 16 served 2.16.840.1.101.3.4.1.3',
  'aes-128-cfb 421 cfb 1 16 16 served 2.16.840.1.101.3.4.1.4',
  'aes-192-ecb 422 ecb 16 0 24 served 2.16.840.1.101.3.4.1.21',
  'aes-192-cbc 423 cbc 16 16 24 served aes192 2.16.840.1.101.3.4.1.22',
  'aes-192-ofb 424 ofb 1 16 24 served 2.16.840.1.101.3.4.1.23',
  'aes-192-cfb 425 cfb 1 16 24 served 2.16.840.1.101.3.4.1.24',
  'aes-256-ecb 426 ecb 16 0 32 served 2.16.840.1.101.3.4.1.41',
  'aes-256-cbc 427 cbc 16 16 32 served aes256 2.16.840.1.101.3.4.1.42',
  'aes-256-ofb 428 ofb 1 16 32 served 2.16.840.1.101.3.4.1.43',
  'aes-256-cfb 429 cfb 1 16 32 served 2.16.840.1.101.3.4.1.44',
  'aes-128-cfb1 650 cfb 1 16 16 served',
  'aes-192-cfb1 651 cfb 1 16 24 served',
  'aes-256-cfb1 652 cfb 1 16 32 served',
  'aes-128-cfb8 653 cfb 1 16 16 served',
  'aes-192-cfb8 654 cfb 1 16 24 served',
  'aes-256-cfb8 655 cfb 1 16 32 served',
  'des-cfb1 656 cfb 1 8 8 legacy',
  'des-cfb8 657 cfb 1 8 8 legacy',
  'des-ede3-cfb1 658 cfb 1 8 24 served',
  'des-ede3-cfb8 659 cfb 1 8 24 served',
  'camellia-128-cbc 751 cbc 16 16 16 served camellia128 1.2.392.200011.61.1.1.1.2',
  'camellia-192-cbc 752 cbc 16 16 24 served camellia192 1.2.392.200011.61.1.1.1.3',
  'camellia-256-cbc 753 cbc 16 16 32 served camellia256 1.2.392.200011.61.1.1.1.4',
  'camellia-128-ecb 754 ecb 16 0 16 served 0.3.4401.5.3.1.9.1',
  'camellia-192-ecb 755 ecb 16 0 24 served 0.3.4401.5.3.1.9.21',
  'camellia-256-ecb 756 ecb 16 0 32 served 0.3.4401.5.3.1.9.41',
  'camellia-128-cfb 757 cfb 1 16 16 served 0.3.4401.5.3.1.9.4',
  'camellia-192-cfb 758 cfb 1 16 24 served 0.3.4401.5.3.1.9.24',
  'camellia-256-cfb 759 cfb 1 16 32 served 0.3.4401.5.3.1.9.44',
  'camellia-128-cfb1 760 cfb 1 16 16 served',
  'camellia-192-cfb1 761 cfb 1 16 24 served',
  'camellia-256-cfb1 762 cfb 1 16 32 served',
  'camellia-128-cfb8 763 cfb 1 16 16 served',
  'camellia-192-cfb8 764 cfb 1 16 24 served',
  'camellia-256-cfb8 765 cfb 1 16 32 served',
  'camellia-128-ofb 766 ofb 1 16 16 served 0.3.4401.5.3.1.9.3',
  'camellia-192-ofb 767 ofb 1 16 24 served 0.3.4401.5.3.1.9.23',
  'camellia-256-ofb 768 ofb 1 16 32 served 0.3.4401.5.3.1.9.43',
  'seed-ecb 776 ecb 16 0 16 legacy 1.2.410.200004.1.3',
  'seed-cbc 777 cbc 16 16 16 legacy seed 1.2.410.200004.1.4',
  'seed-ofb 778 ofb 1 16 16 legacy 1.2.410.200004.1.6',
  'seed-cfb 779 cfb 1 16 16 legacy 1.2.410.200004.1.5',
  'id-aes128-wrap 788 wrap 8 8 16 served aes-128-wrap aes128-wrap 2.16.840.1.101.3.4.1.5',
  'id-aes192-wrap 789 wrap 8 8 24 served aes-192-wrap aes192-wrap 2.16.840.1.101.3.4.1.25',
  'id-aes256-wrap 790 wrap 8 8 32 served aes-256-wrap aes256-wrap 2.16.840.1.101.3.4.1.45',
  'id-aes128-gcm 895 gcm 1 12 16 served aes-128-gcm 2.16.840.1.101.3.4.1.6',
  'id-aes128-ccm 896 ccm 1 12 16 served aes-128-ccm 2.16.840.1.101.3.4.1.7',
  'id-aes128-wrap-pad 897 wrap 8 4 16 served aes-128-wrap-pad aes128-wrap-pad 2.16.840.1.101.3.4.1.8',
  'id-aes192-gcm 898 gcm 1 12 24 served aes-192-gcm 2.16.840.1.101.3.4.1.26',
  'id-aes192-ccm 899 ccm 1 12 24 served aes-192-ccm 2.16.840.1.101.3.4.1.27',
  'id-aes192-wrap-pad 900 wrap 8 4 24 served aes-192-wrap-pad aes192-wrap-pad 2.16.840.1.101.3.4.1.28',
  'id-aes256-gcm 901 gcm 1 12 32 served aes-256-gcm 2.16.840.1.101.3.4.1.46',
  'id-aes256-ccm 902 ccm 1 12 32 served aes-256-ccm 2.16.840.1.101.3.4.1.47',
  'id-aes256-wrap-pad 903 wrap 8 4 32 served aes-256-wrap-pad aes256-wrap-pad 2.16.840.1.101.3.4.1.48',
  'aes-128-ctr 904 ctr 1 16 16 served',
  'aes-192-ctr 905 ctr 1 16 24 served',
  'aes-256-ctr 906 ctr 1 16 32 served',
  'aes-128-xts 913 xts 1 16 32 served 1.3.111.2.1619.0.1.1',
  'aes-256-xts 914 xts 1 16 64 served 1.3.111.2.1619.0.1.2',
  'rc4-hmac-md5 915 stream 0 0 16 legacy',
  'aes-128-cbc-hmac-sha1 916 cbc 16 16 16 served',
  'aes-256-cbc-hmac-sha1 918 cbc 16 16 32 served',
  'aes-128-cbc-hmac-sha256 948 cbc 16 16 16 served',
  'aes-256-cbc-hmac-sha256 950 cbc 16 16 32 served',
  'aes-128-ocb 958 ocb 16 12 16 served',
  'aes-192-ocb 959 ocb 16 12 24 served',
  'aes-256-ocb 960 ocb 16 12 32 served',
  'camellia-128-ctr 963 ctr 1 16 16 served 0.3.4401.5.3.1.9.9',
  'camellia-192-ctr 967 ctr 1 16 24 served 0.3.4401.5.3.1.9.29',
  'camellia-256-ctr 971 ctr 1 16 32 served 0.3.4401.5.3.1.9.49',
  'chacha20-poly1305 1018 stream 0 12 32 served',
  'chacha20 1019 stream 0 16 32 served',
  'aria-128-ecb 1065 ecb 16 0 16 served 1.2.410.200046.1.1.1',
  'aria-128-cbc 1066 cbc 16 16 16 served aria128 1.2.410.200046.1.1.2',
  'aria-128-cfb 1067 cfb 1 16 16 served 1.2.410.200046.1.1.3',
  'aria-128-ofb 1068 ofb 1 16 16 served 1.2.410.200046.1.1.4',
  'aria-128-ctr 1069 ctr 1 16 16 served 1.2.410.200046.1.1.5',
  'aria-192-ecb 1070 ecb 16 0 24 served 1.2.410.200046.1.1.6',
  'aria-192-cbc 1071 cbc 16 16 24 served aria192 1.2.410.200046.1.1.7',
  'aria-192-cfb 1072 cfb 1 16 24 served 1.2.410.200046.1.1.8',
  'aria-192-ofb 1073 ofb 1 16 24 served 1.2.410.200046.1.1.9',
  'aria-192-ctr 1074 ctr 1 16 24 served 1.2.410.200046.1.1.10',
  'aria-256-ecb 1075 ecb 16 0 32 served 1.2.410.200046.1.1.11',
  'aria-256-cbc 1076 cbc 16 16 32 served aria256 1.2.410.200046.1.1.12',
  'aria-256-cfb 1077 cfb 1 16 32 served 1.2.410.200046.1.1.13',
  'aria-256-ofb 1078 ofb 1 16 32 served 1.2.410.200046.1.1.14',
  'aria-256-ctr 1079 ctr 1 16 32 served 1.2.410.200046.1.1.15',
  'aria-128-cfb1 1080 cfb 1 16 16 served',
  'aria-192-cfb1 1081 cfb 1 16 24 served',
  'aria-256-cfb1 1082 cfb 1 16 32 served',
  'aria-128-cfb8 1083 cfb 1 16 16 served',
  'aria-192-cfb8 1084 cfb 1 16 24 served',
  'aria-256-cfb8 1085 cfb 1 16 32 served',
  'aria-128-ccm 1120 ccm 1 12 16 served 1.2.410.200046.1.1.37',
  'aria-192-ccm 1121 ccm 1 12 24 served 1.2.410.200046.1.1.38',
  'aria-256-ccm 1122 ccm 1 12 32 served 1.2.410.200046.1.1.39',
  'aria-128-gcm 1123 gcm 1 12 16 served 1.2.410.200046.1.1.34',
  'aria-192-gcm 1124 gcm 1 12 24 served 1.2.410.200046.1.1.35',
  'aria-256-gcm 1125 gcm 1 12 32 served 1.2.410.200046.1.1.36',
  'sm4-ecb 1133 ecb 16 0 16 served 1.2.156.10197.1.104.1',
  'sm4-cbc 1134 cbc 16 16 16 served sm4 1.2.156.10197.1.104.2',
  'sm4-ofb 1135 ofb 1 16 16 served sm4-ofb128 1.2.156.10197.1.104.3',
  'sm4-cfb 1137 cfb 1 16 16 served sm4-cfb128 1.2.156.10197.1.104.4',
  'sm4-ctr 1139 ctr 1 16 16 served 1.2.156.10197.1.104.7'
]

const byName = new Map<string, CipherRow>()
const byNid = new Map<number, CipherRow>()
for (const line of TABLE) {
  const [name, nid, mode, blockSize, ivLength, keyLength, kind, ...aliases] = line.split(' ') as [string, string, CipherMode, string, string, string, string, ...string[]]
  const row: CipherRow = { name, nid: Number(nid), mode, blockSize: Number(blockSize), ivLength: Number(ivLength), keyLength: Number(keyLength), legacy: kind === 'legacy' }
  for (const asked of [name, ...aliases]) byName.set(asked, row)
  byNid.set(row.nid, row)
}

/** The row a name stands for, in any case, as OpenSSL reads a cipher's name. */
export function cipherRow (name: string): CipherRow | undefined {
  return byName.get(name.toLowerCase())
}

const IV_RANGES: Partial<Record<CipherMode, readonly [number, number]>> = { gcm: [-2147483648, 2147483647], ccm: [7, 13], ocb: [1, 15] }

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
  const row = typeof nameOrNid === 'string' ? cipherRow(nameOrNid) : byNid.get(nameOrNid)
  if (row === undefined) return undefined
  if (row.legacy && (keyLength !== undefined || ivLength !== undefined)) return undefined
  if (keyLength !== undefined && keyLength !== row.keyLength) return undefined
  // GCM takes an initialisation vector of any length, CCM one of 7 to 13 bytes and OCB one of 1 to 15; every other mode
  // has the one length its row says (none for ECB).
  const range = IV_RANGES[row.mode]
  if (ivLength !== undefined && (range === undefined ? ivLength !== row.ivLength : ivLength < range[0] || ivLength > range[1])) return undefined
  const iv = range !== undefined && ivLength !== undefined ? ivLength : row.ivLength
  // Key order as Node's: mode, name, nid, blockSize, ivLength, keyLength; a vector of length 0 is left out.
  return { mode: row.mode, name: row.name, nid: row.nid, ...(row.blockSize !== 0 ? { blockSize: row.blockSize } : {}), ...(iv !== 0 ? { ivLength: iv } : {}), keyLength: row.keyLength }
}
