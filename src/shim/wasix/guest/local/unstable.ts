// `wasi_unstable`, the snapshot before preview 1, which older builds import and Wasmer still runs. Its functions are
// preview 1's but for three: the numbers of `whence`, the shape of a `filestat` and the shape of a subscription.
// Each is answered by preview 1's function, with the program's memory translated around the call. Such a program has one
// thread, so what the call writes past the older structure is put back before anything can read it.

import { E } from '../../errno.js'
import type { Guest, ImportFunction } from '../types.js'

export const UNSTABLE = 'wasi_unstable'

/** `CUR`, `END`, `SET` as preview 1's `SET`, `CUR`, `END`. */
const WHENCE = [1, 2, 0]
const STAT = 56
const STAT_NOW = 64
const SUBSCRIPTION = 56
const SUBSCRIPTION_NOW = 48
const CLOCK = 0

type Args = Array<number | bigint>
type Adapter = (guest: Guest, inner: (...args: Args) => unknown, args: Args) => unknown

function statInto (guest: Guest, at: number, inner: (...args: Args) => unknown, args: Args): unknown {
  const bytes = guest.memory.bytes(at >>> 0, STAT_NOW)
  const after = bytes.slice(STAT)
  const before = bytes.slice(0, STAT)
  const result = inner(...args)
  const written = guest.memory.bytes(at >>> 0, STAT_NOW)
  if (result !== E.SUCCESS) {
    written.set(before)
    written.set(after, STAT)
    return result
  }
  const now = new DataView(written.slice().buffer)
  const old = new DataView(new ArrayBuffer(STAT))
  for (const offset of [0, 8]) old.setBigUint64(offset, now.getBigUint64(offset, true), true)
  old.setUint8(16, now.getUint8(16))
  old.setUint32(20, Number(now.getBigUint64(24, true)), true)
  for (const offset of [24, 32, 40, 48]) old.setBigUint64(offset, now.getBigUint64(offset + 8, true), true)
  written.set(new Uint8Array(old.buffer))
  written.set(after, STAT)
  return result
}

const ADAPTERS: Readonly<Record<string, Adapter>> = {
  fd_seek: (_, inner, [fd, offset, whence, result]) => inner(fd as number, offset as bigint, WHENCE[whence as number] ?? whence as number, result as number),
  fd_filestat_get: (guest, inner, args) => statInto(guest, args[1] as number, inner, args),
  path_filestat_get: (guest, inner, args) => statInto(guest, args[4] as number, inner, args),
  poll_oneoff: (guest, inner, args) => {
    const [at, , count] = args as number[]
    const length = (count as number >>> 0) * SUBSCRIPTION
    const bytes = guest.memory.bytes((at as number) >>> 0, length)
    const saved = bytes.slice()
    const old = new DataView(saved.buffer)
    const now = new Uint8Array(length)
    const view = new DataView(now.buffer)
    for (let index = 0; index < (count as number >>> 0); index++) {
      const from = index * SUBSCRIPTION
      const to = index * SUBSCRIPTION_NOW
      const tag = old.getUint8(from + 8)
      now.set(saved.subarray(from, from + 16), to)
      // A clock's own identifier, which preview 1 has no room for, comes first.
      if (tag === CLOCK) now.set(saved.subarray(from + 24, from + 56), to + 16)
      else view.setUint32(to + 16, old.getUint32(from + 16, true), true)
    }
    bytes.set(now)
    try {
      return inner(...args)
    } finally {
      guest.memory.bytes((at as number) >>> 0, length).set(saved)
    }
  }
}

/** What a program's `wasi_unstable.name` is given, over `inner`, preview 1's function of that name. */
export function unstable (guest: Guest, name: string, inner: ImportFunction): ImportFunction {
  const adapter = Object.hasOwn(ADAPTERS, name) ? ADAPTERS[name] : undefined
  if (adapter === undefined) return inner
  return (...args: never[]) => {
    try {
      return adapter(guest, inner as unknown as (...args: Args) => unknown, args as unknown as Args)
    } catch (error) {
      if (error instanceof RangeError) return E.MEMVIOLATION
      throw error
    }
  }
}
