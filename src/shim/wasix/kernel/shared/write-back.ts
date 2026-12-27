// Writing back what a mapping changed: the blocks of memory that differ from what the file was last seen to hold.

import { MAX_READ, type Positioned } from '../vfs/positioned.js'

/** The unit a change is found and written in. */
const BLOCK = 4096

/** Writes the changed blocks of the first `size` bytes to `file` and marks them seen. `bytes` answers a fresh view. */
export async function writeChanged (file: Positioned, size: number, bytes: () => Uint8Array, seen: Uint8Array): Promise<void> {
  let live = bytes()
  const changed = (at: number): boolean => {
    for (let index = at; index < Math.min(at + BLOCK, size); index++) if (live[index] !== seen[index]) return true
    return false
  }
  for (let at = 0; at < size; at += BLOCK) {
    if (!changed(at)) continue
    let end = at + BLOCK
    while (end < size && end - at < MAX_READ && changed(end)) end += BLOCK
    const piece = live.slice(at, Math.min(end, size))
    await file.writeBack(at, piece, seen.slice(at, at + piece.length))
    seen.set(piece, at)
    live = bytes()
    at = end - BLOCK
  }
}
