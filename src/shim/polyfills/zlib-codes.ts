// `zlib.codes`: zlib's status codes by name and by number, frozen, as Node builds it from its constants.

import { ZLIB_CONSTANTS } from './zlib-constants.js'

const NAMES = ['Z_OK', 'Z_STREAM_END', 'Z_NEED_DICT', 'Z_ERRNO', 'Z_STREAM_ERROR', 'Z_DATA_ERROR', 'Z_MEM_ERROR', 'Z_BUF_ERROR', 'Z_VERSION_ERROR'] as const

const table: Record<string, string | number> = {}
for (const name of NAMES) table[name] = ZLIB_CONSTANTS[name]
for (const name of NAMES) table[ZLIB_CONSTANTS[name]] = name

export const codes: Readonly<Record<string, string | number>> = Object.freeze(table)
