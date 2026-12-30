// A name, a path or an argument is bytes to Linux, whatever their encoding, and a string here. A byte that is no part
// of UTF-8 becomes the lone surrogate U+DC80 to U+DCFF, and goes out as that byte again.

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const encoder = new TextEncoder()
const ESCAPE = 0xdc00
const ESCAPED = /([\udc80-\udcff])/u

export function textOfBytes (bytes: Uint8Array): string {
  // A copy: TextDecoder refuses a view of shared memory, which a program's is.
  const copy = bytes.slice()
  try {
    return utf8.decode(copy)
  } catch {
    let out = ''
    for (let at = 0; at < copy.length;) {
      const lead = copy[at] as number
      const length = lead < 0x80 ? 1 : lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : 2
      try {
        out += utf8.decode(copy.subarray(at, at + length))
        at += length
      } catch {
        out += String.fromCharCode(ESCAPE + lead)
        at += 1
      }
    }
    return out
  }
}

/** The bytes the string was made of. */
export function bytesOfText (value: string): Uint8Array {
  if (!ESCAPED.test(value)) return encoder.encode(value)
  const parts = value.split(ESCAPED).map((part) => ESCAPED.test(part) ? Uint8Array.of(part.charCodeAt(0) - ESCAPE) : encoder.encode(part))
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

/** The longest name a folder of Linux holds, in bytes. */
const MAX_NAME = 255
/** A name of fewer characters has no more bytes than that: three each at the most. */
const MAY_BE_LONG = /[^/]{86}/

/** Whether a name in `path` is longer than Linux takes, so that a look for it is refused and does not find nothing. */
export const hasLongName = (path: string): boolean => MAY_BE_LONG.test(path) && path.split('/').some((name) => bytesOfText(name).length > MAX_NAME)
