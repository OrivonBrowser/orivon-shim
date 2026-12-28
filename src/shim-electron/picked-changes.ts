// The changes a synchronous descriptor makes to a picked file, as they are carried out behind: only the bytes it
// changed, through the pick's own handle. What another program has written to the rest of the file stays.

import type { FileHandle } from '../contracts/handles.js'

const CHUNK = 1024 * 1024

/** `parts` are one run of bytes: from `position`, or from wherever the file ends by then. */
export type Change =
  | { readonly kind: 'write', readonly position: number, parts: Uint8Array[], length: number }
  | { readonly kind: 'append', parts: Uint8Array[], length: number }
  | { readonly kind: 'truncate', readonly length: number }

const copied = (data: Uint8Array): Uint8Array => new Uint8Array(data)

export const writeAt = (position: number, data: Uint8Array): Change => ({ kind: 'write', position, parts: [copied(data)], length: data.length })
export const appendOf = (data: Uint8Array): Change => ({ kind: 'append', parts: [copied(data)], length: data.length })

/** Adds `next` to the changes waiting, into the last one where it only goes on from it or writes over all of it. */
export function addChange (waiting: Change[], next: Change): void {
  const last = waiting[waiting.length - 1]
  if (last !== undefined && last.kind !== 'truncate' && next.kind !== 'truncate') {
    const goesOn = last.kind === 'append' ? next.kind === 'append' : next.kind === 'write' && next.position === last.position + last.length
    if (goesOn) {
      for (const part of next.parts) last.parts.push(part)
      last.length += next.length
      return
    }
    if (last.kind === 'write' && next.kind === 'write' && next.position === last.position && next.length >= last.length) {
      waiting[waiting.length - 1] = next
      return
    }
  }
  waiting.push(next)
}

/** Writes all of `bytes` at `position`: a write may take fewer than it was given, as on a disk that is filling up. */
export async function writeWhole (file: FileHandle, position: number, bytes: Uint8Array): Promise<void> {
  for (let at = 0; at < bytes.length;) {
    const wrote = await file.write({ position: position + at, data: bytes.subarray(at, at + CHUNK) })
    if (!(wrote > 0)) throw Object.assign(new Error('the file could not be written: no space was left for the rest of it'), { name: 'OrivonError', code: 'internal', platformCode: 'ENOSPC' })
    at += wrote
  }
}

function joined (parts: readonly Uint8Array[], length: number): Uint8Array {
  const bytes = new Uint8Array(length)
  let at = 0
  for (const part of parts) { bytes.set(part, at); at += part.length }
  return bytes
}

/** Makes `changes` through `file`, in order, and syncs it. */
export async function applyChanges (file: FileHandle, changes: readonly Change[]): Promise<void> {
  for (const change of changes) {
    if (change.kind === 'truncate') await file.truncate(change.length)
    else await writeWhole(file, change.kind === 'write' ? change.position : (await file.stat()).size, joined(change.parts, change.length))
  }
  await file.sync()
}
