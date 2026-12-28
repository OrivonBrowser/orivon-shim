// What a `data:` address holds, read as the URL standard reads it: `%41` is a byte, and a `%` that starts no escape
// stays as it is, as in `width:100%`.

/** The bytes `text` names; the rest of it in UTF-8. */
export function percentBytes (text: string): Uint8Array<ArrayBuffer> {
  const bytes: number[] = []
  const source = new TextEncoder().encode(text)
  for (let at = 0; at < source.length; at++) {
    const hex = source[at] === 37 ? String.fromCharCode(source[at + 1] ?? 0, source[at + 2] ?? 0) : ''
    if (/^[0-9a-f]{2}$/i.test(hex)) { bytes.push(parseInt(hex, 16)); at += 2 } else bytes.push(source[at]!)
  }
  return new Uint8Array(bytes)
}

/** `percentBytes` read as UTF-8 text. */
export const percentText = (text: string): string => new TextDecoder().decode(percentBytes(text))
