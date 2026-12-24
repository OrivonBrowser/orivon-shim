// A listed name as the `encoding` of a listing reads it: the bytes themselves for `buffer`, text in that encoding for any
// other but UTF-8. A leaf, so core.ts, core-sync.ts and the walks share it.

import { Buffer } from 'buffer'
import { bytesOfText } from './name-bytes.js'

export function nameIn (name: string, encoding: string | null | undefined): string | Uint8Array {
  const lower = encoding?.toLowerCase()
  if (lower === undefined || lower === 'utf8' || lower === 'utf-8') return name
  const bytes = Buffer.from(bytesOfText(name))
  return lower === 'buffer' ? bytes : bytes.toString(encoding as BufferEncoding)
}
