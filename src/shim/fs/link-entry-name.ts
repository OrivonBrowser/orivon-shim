// The name of the entry file that holds one symbolic link (link-store.ts): the FNV-1a 64-bit hash of the link's key, as
// its UTF-8 bytes, in 16 lowercase hex digits. Hex keeps the name safe on Windows and on a disk that ignores case, and
// the length stays the same however deep the link's path is. Two keys may share a name; link-store.ts then takes the
// next free `<name>-<n>`, and the entry's own `path` says whose it is.

const OFFSET = 0xcbf29ce484222325n
const PRIME = 0x100000001b3n
const MASK = 0xffffffffffffffffn

export function entryNameFor (key: string): string {
  let hash = OFFSET
  for (const byte of new TextEncoder().encode(key)) hash = ((hash ^ BigInt(byte)) * PRIME) & MASK
  return hash.toString(16).padStart(16, '0')
}
