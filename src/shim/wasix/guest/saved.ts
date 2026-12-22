// A stack as one run of bytes: what fork hands through the kernel to the child. It is written in the parent's memory before
// the memory is copied, and read back by the child, so the kernel only moves it.

import type { Globals } from './asyncify.js'
import type { HandlerFrame } from './reentry.js'
import { Snapshots, type Snapshot } from './snapshots.js'

export interface SavedState {
  readonly frames: Uint8Array
  readonly globals: Globals
  readonly handlers: readonly HandlerFrame[]
  readonly snapshots: Snapshots
}

interface Header {
  readonly globals: Record<string, number | { readonly big: string }>
  readonly handlers: readonly HandlerFrame[]
  readonly frames: number
  readonly tag: readonly [number, number]
  readonly next: number
  readonly snapshots: ReadonlyArray<readonly [number, Header['globals'], readonly HandlerFrame[], number]>
}

function plain (globals: Globals): Header['globals'] {
  return Object.fromEntries(Object.entries(globals).map(([name, value]) => [name, typeof value === 'bigint' ? { big: String(value) } : value]))
}

function typed (globals: Header['globals']): Globals {
  return Object.fromEntries(Object.entries(globals).map(([name, value]) => [name, typeof value === 'object' ? BigInt(value.big) : value]))
}

export function encodeState ({ frames, globals, handlers, snapshots }: SavedState): Uint8Array {
  const kept = [...snapshots.kept]
  const header: Header = {
    globals: plain(globals),
    handlers,
    frames: frames.length,
    tag: snapshots.tag,
    next: snapshots.next,
    snapshots: kept.map(([id, snapshot]) => [id, plain(snapshot.globals), snapshot.handlers, snapshot.frames.length])
  }
  const json = new TextEncoder().encode(JSON.stringify(header))
  const parts = [frames, ...kept.map(([, snapshot]) => snapshot.frames)]
  const out = new Uint8Array(4 + json.length + parts.reduce((sum, part) => sum + part.length, 0))
  new DataView(out.buffer).setUint32(0, json.length, true)
  out.set(json, 4)
  let at = 4 + json.length
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

export function decodeState (bytes: Uint8Array): SavedState {
  const length = new DataView(bytes.buffer, bytes.byteOffset).getUint32(0, true)
  const header = JSON.parse(new TextDecoder().decode(bytes.slice(4, 4 + length))) as Header
  let at = 4 + length
  const take = (size: number): Uint8Array => bytes.slice(at, at += size)
  const frames = take(header.frames)
  const kept = header.snapshots.map(([id, globals, handlers, size]): [number, Snapshot] => [id, { globals: typed(globals), handlers, frames: take(size) }])
  return { frames, globals: typed(header.globals), handlers: header.handlers, snapshots: new Snapshots(header.tag, kept, header.next) }
}
