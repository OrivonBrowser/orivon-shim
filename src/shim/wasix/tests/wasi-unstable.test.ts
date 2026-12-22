// `wasi_unstable` over preview 1's functions: the numbers of `whence`, the older `filestat` and the older subscription.

import { describe, expect, it } from 'vitest'
import { GuestMemory } from '../../wasi/memory.js'
import { unstable } from '../guest/local/unstable.js'
import type { Guest } from '../guest/types.js'

const memory = new GuestMemory()
memory.bind(new WebAssembly.Memory({ initial: 1 }))
const guest = { memory } as unknown as Guest
const view = (): DataView => new DataView(memory.bytes(0, 512).buffer)

const adapted = (name: string, inner: (...args: never[]) => unknown): (...args: unknown[]) => unknown =>
  unstable(guest, name, inner) as (...args: unknown[]) => unknown

describe('wasi_unstable', () => {
  it('numbers whence as CUR, END, SET', () => {
    const seen: unknown[] = []
    const seek = adapted('fd_seek', (...args: never[]) => { seen.push(args[2]); return 0 })
    for (const whence of [0, 1, 2]) seek(3, 0n, whence, 8)
    expect(seen).toEqual([1, 2, 0])
  })

  it('writes a 56-byte filestat and leaves what follows it', () => {
    memory.bytes(100, 80).fill(0xee)
    const stat = adapted('fd_filestat_get', () => {
      const out = view()
      for (const [at, value] of [[0, 1n], [8, 2n], [24, 3n], [32, 4n], [40, 5n], [48, 6n], [56, 7n]] as const) out.setBigUint64(100 + at, value, true)
      out.setUint8(116, 4)
      return 0
    })
    expect(stat(3, 100)).toBe(0)
    const out = view()
    expect([out.getBigUint64(100, true), out.getBigUint64(108, true), out.getUint8(116), out.getUint32(120, true)]).toEqual([1n, 2n, 4, 3])
    expect([124, 132, 140, 148].map((at) => out.getBigUint64(at, true))).toEqual([4n, 5n, 6n, 7n])
    expect([...memory.bytes(156, 8)]).toEqual(Array(8).fill(0xee))
  })

  it('hands a clock subscription over without its identifier and gives the program its bytes back', () => {
    const out = view()
    memory.bytes(200, 112).fill(0)
    out.setBigUint64(200, 9n, true)
    out.setBigUint64(216, 1234n, true) // the identifier preview 1 has no room for
    out.setUint32(224, 1, true)
    out.setBigUint64(232, 1000n, true)
    out.setBigUint64(256, 10n, true)
    out.setUint8(264, 1)
    out.setUint32(272, 7, true)
    const before = memory.bytes(200, 112).slice()
    let given: unknown[] = []
    const poll = adapted('poll_oneoff', () => {
      const now = view()
      given = [now.getBigUint64(200, true), now.getUint8(208), now.getUint32(216, true), now.getBigUint64(224, true), now.getBigUint64(248, true), now.getUint8(256), now.getUint32(264, true)]
      return 0
    })
    expect(poll(200, 400, 2, 390)).toBe(0)
    expect(given).toEqual([9n, 0, 1, 1000n, 10n, 1, 7])
    expect(memory.bytes(200, 112)).toEqual(before)
  })
})
